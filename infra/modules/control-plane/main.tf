# The control plane: one image (apps/cloud) in three roles on ECS Fargate behind one ALB.
#   api     oRPC API, Stripe webhooks and the panel (static export) on app.<domain>
#   worker  provisioner and reconciler (no ingress)
#   edge    *.box.<domain> into the boxes over iroh (ADR 0016)
# Secrets are SSM SecureString parameters under /agentbox/<env>/. OpenTofu creates them with a
# placeholder and never touches the value again; set the real values with `aws ssm put-parameter`.

variable "name" {
  description = "Prefix for every resource, e.g. agentbox-staging."
  type        = string
}

variable "env" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "subnet_ids" {
  description = "Public subnets: tasks get a public IP for egress (no NAT gateway)."
  type        = list(string)
}

variable "certificate_arn" {
  description = "ACM certificate covering app_host and *.box_domain."
  type        = string
}

variable "app_host" {
  type = string
}

variable "box_domain" {
  type = string
}

variable "image_tag" {
  type = string
}

variable "desired_count" {
  description = "Tasks per role; 0 until the first image is pushed."
  type        = map(number)
  default     = { api = 1, worker = 1, edge = 1 }
}

variable "database" {
  type = object({
    host                = string
    port                = number
    name                = string
    username            = string
    password_secret_arn = string
  })
}

variable "environment" {
  description = "Extra plain environment variables for every task."
  type        = map(string)
  default     = {}
}

variable "alarm_email" {
  description = "Where alarms go; empty for none (the SNS topic exists either way)."
  type        = string
  default     = ""
}

data "aws_region" "current" {}
data "aws_caller_identity" "current" {}

locals {
  port = 8080
  roles = {
    api    = { cpu = 256, memory = 512, ingress = true }
    worker = { cpu = 256, memory = 512, ingress = false }
    edge   = { cpu = 512, memory = 1024, ingress = true }
  }
  secrets = [
    "session-secret",
    "stripe-secret-key",
    "stripe-webhook-secret",
    "hcloud-token",
    "claim-signing-key",
    "edge-signing-key",
    "box-callback-secret",
    "edge-iroh-key",
    "github-client-secret",
  ]
  ssm_prefix = "/agentbox/${var.env}"
  environment = merge(var.environment, {
    AGENTBOX_ENV  = var.env
    APP_URL       = "https://${var.app_host}"
    BOX_DOMAIN    = var.box_domain
    PORT          = tostring(local.port)
    DATABASE_HOST = var.database.host
    DATABASE_PORT = tostring(var.database.port)
    DATABASE_NAME = var.database.name
    DATABASE_USER = var.database.username
  })
}

# ---------------------------------------------------------------- image, cluster, logs

resource "aws_ecr_repository" "cloud" {
  name                 = var.name
  image_tag_mutability = "IMMUTABLE"
  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_ecr_lifecycle_policy" "cloud" {
  repository = aws_ecr_repository.cloud.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Keep the last 30 images"
      selection    = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 30 }
      action       = { type = "expire" }
    }]
  })
}

resource "aws_ecs_cluster" "this" {
  name = var.name
}

resource "aws_cloudwatch_log_group" "role" {
  for_each          = local.roles
  name              = "/agentbox/${var.env}/${each.key}"
  retention_in_days = 30
}

# ---------------------------------------------------------------- secrets

resource "aws_ssm_parameter" "secret" {
  for_each = toset(local.secrets)
  name     = "${local.ssm_prefix}/${each.key}"
  type     = "SecureString"
  value    = "unset"
  lifecycle {
    ignore_changes = [value]
  }
}

# ---------------------------------------------------------------- IAM

data "aws_iam_policy_document" "ecs_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "execution" {
  name               = "${var.name}-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

resource "aws_iam_role_policy_attachment" "execution" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

data "aws_iam_policy_document" "read_secrets" {
  statement {
    actions   = ["ssm:GetParameters"]
    resources = [for p in aws_ssm_parameter.secret : p.arn]
  }
  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [var.database.password_secret_arn]
  }
}

resource "aws_iam_role_policy" "execution_secrets" {
  name   = "read-secrets"
  role   = aws_iam_role.execution.id
  policy = data.aws_iam_policy_document.read_secrets.json
}

resource "aws_iam_role" "task" {
  name               = "${var.name}-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

data "aws_iam_policy_document" "task" {
  statement {
    sid       = "MagicLinksAndBillingMail"
    actions   = ["ses:SendEmail", "ses:SendRawEmail"]
    resources = ["arn:aws:ses:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:identity/*"]
  }
}

resource "aws_iam_role_policy" "task" {
  name   = "task"
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.task.json
}

# ---------------------------------------------------------------- network

resource "aws_security_group" "alb" {
  name   = "${var.name}-alb"
  vpc_id = var.vpc_id

  ingress {
    from_port        = 443
    to_port          = 443
    protocol         = "tcp"
    cidr_blocks      = ["0.0.0.0/0"]
    ipv6_cidr_blocks = ["::/0"]
  }
  ingress {
    from_port        = 80
    to_port          = 80
    protocol         = "tcp"
    cidr_blocks      = ["0.0.0.0/0"]
    ipv6_cidr_blocks = ["::/0"]
  }
  egress {
    from_port   = local.port
    to_port     = local.port
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "tasks" {
  name   = "${var.name}-tasks"
  vpc_id = var.vpc_id

  ingress {
    description     = "Only the load balancer"
    from_port       = local.port
    to_port         = local.port
    protocol        = "tcp"
    security_groups = [aws_security_group.alb.id]
  }
  egress {
    description = "Stripe, Hetzner API, iroh (UDP) to the boxes, Postgres"
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

# ---------------------------------------------------------------- load balancer

resource "aws_lb" "this" {
  name               = var.name
  load_balancer_type = "application"
  subnets            = var.subnet_ids
  security_groups    = [aws_security_group.alb.id]
  # Browser streams and Hermes UI event streams stay open for a long time.
  idle_timeout = 3600
}

resource "aws_lb_target_group" "role" {
  for_each    = { for k, v in local.roles : k => v if v.ingress }
  name        = "${var.name}-${each.key}"
  port        = local.port
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = var.vpc_id
  health_check {
    path    = "/healthz"
    matcher = "200"
  }
}

resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.this.arn
  port              = 80
  protocol          = "HTTP"
  default_action {
    type = "redirect"
    redirect {
      port        = "443"
      protocol    = "HTTPS"
      status_code = "HTTP_301"
    }
  }
}

resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.this.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.certificate_arn
  default_action {
    type = "fixed-response"
    fixed_response {
      content_type = "text/plain"
      message_body = "not found"
      status_code  = "404"
    }
  }
}

resource "aws_lb_listener_rule" "api" {
  listener_arn = aws_lb_listener.https.arn
  priority     = 10
  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.role["api"].arn
  }
  condition {
    host_header {
      values = [var.app_host]
    }
  }
}

resource "aws_lb_listener_rule" "edge" {
  listener_arn = aws_lb_listener.https.arn
  priority     = 20
  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.role["edge"].arn
  }
  condition {
    host_header {
      values = ["*.${var.box_domain}"]
    }
  }
}

# ---------------------------------------------------------------- services

resource "aws_ecs_task_definition" "role" {
  for_each                 = local.roles
  family                   = "${var.name}-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = each.value.cpu
  memory                   = each.value.memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }
  container_definitions = jsonencode([{
    name         = each.key
    image        = "${aws_ecr_repository.cloud.repository_url}:${var.image_tag}"
    command      = [each.key]
    essential    = true
    portMappings = each.value.ingress ? [{ containerPort = local.port, protocol = "tcp" }] : []
    environment  = [for k, v in local.environment : { name = k, value = v }]
    secrets = concat(
      [{ name = "DATABASE_PASSWORD", valueFrom = "${var.database.password_secret_arn}:password::" }],
      [for k, p in aws_ssm_parameter.secret : { name = upper(replace(k, "-", "_")), valueFrom = p.arn }],
    )
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.role[each.key].name
        awslogs-region        = data.aws_region.current.region
        awslogs-stream-prefix = each.key
      }
    }
  }])
}

resource "aws_ecs_service" "role" {
  for_each        = local.roles
  name            = each.key
  cluster         = aws_ecs_cluster.this.id
  task_definition = aws_ecs_task_definition.role[each.key].arn
  desired_count   = lookup(var.desired_count, each.key, 1)
  launch_type     = "FARGATE"

  network_configuration {
    subnets          = var.subnet_ids
    security_groups  = [aws_security_group.tasks.id]
    assign_public_ip = true
  }

  dynamic "load_balancer" {
    for_each = each.value.ingress ? [each.key] : []
    content {
      target_group_arn = aws_lb_target_group.role[each.key].arn
      container_name   = each.key
      container_port   = local.port
    }
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  depends_on = [aws_lb_listener.https]
}

output "alb_dns_name" {
  value = aws_lb.this.dns_name
}

output "alb_zone_id" {
  value = aws_lb.this.zone_id
}

output "ecr_repository_url" {
  value = aws_ecr_repository.cloud.repository_url
}

output "cluster_name" {
  value = aws_ecs_cluster.this.name
}

output "task_security_group_id" {
  value = aws_security_group.tasks.id
}

output "ssm_prefix" {
  value = local.ssm_prefix
}

# ---------------------------------------------------------------- alarms

resource "aws_sns_topic" "alarms" {
  name = "${var.name}-alarms"
}

resource "aws_sns_topic_subscription" "email" {
  count     = var.alarm_email == "" ? 0 : 1
  topic_arn = aws_sns_topic.alarms.arn
  protocol  = "email"
  endpoint  = var.alarm_email
}

# The roles log JSON lines; every `"level":"error"` and every failed box counts.
resource "aws_cloudwatch_log_metric_filter" "errors" {
  for_each       = local.roles
  name           = "${var.name}-${each.key}-errors"
  log_group_name = aws_cloudwatch_log_group.role[each.key].name
  pattern        = "{ $.level = \"error\" }"
  metric_transformation {
    name      = "${each.key}-errors"
    namespace = var.name
    value     = "1"
  }
}

resource "aws_cloudwatch_log_metric_filter" "box_failed" {
  name           = "${var.name}-box-failed"
  log_group_name = aws_cloudwatch_log_group.role["worker"].name
  pattern        = "{ $.event = \"box.failed\" }"
  metric_transformation {
    name      = "box-failed"
    namespace = var.name
    value     = "1"
  }
}

resource "aws_cloudwatch_log_metric_filter" "trial_auto_stopped" {
  name           = "${var.name}-trial-auto-stopped"
  log_group_name = aws_cloudwatch_log_group.role["worker"].name
  pattern        = "{ $.event = \"trial.auto_stopped\" }"
  metric_transformation {
    name      = "trial-auto-stopped"
    namespace = var.name
    value     = "1"
  }
}

locals {
  log_alarms = merge(
    { for k in keys(local.roles) : "${k}-errors" => { metric = "${k}-errors", threshold = 5 } },
    { box-failed = { metric = "box-failed", threshold = 0 } },
    { trial-auto-stopped = { metric = "trial-auto-stopped", threshold = 0 } },
  )
}

resource "aws_cloudwatch_metric_alarm" "logs" {
  for_each            = local.log_alarms
  alarm_name          = "${var.name}-${each.key}"
  namespace           = var.name
  metric_name         = each.value.metric
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = each.value.threshold
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]
  depends_on = [
    aws_cloudwatch_log_metric_filter.errors,
    aws_cloudwatch_log_metric_filter.box_failed,
    aws_cloudwatch_log_metric_filter.trial_auto_stopped,
  ]
}

resource "aws_cloudwatch_metric_alarm" "unhealthy" {
  for_each            = aws_lb_target_group.role
  alarm_name          = "${var.name}-${each.key}-unhealthy"
  namespace           = "AWS/ApplicationELB"
  metric_name         = "HealthyHostCount"
  statistic           = "Minimum"
  period              = 60
  evaluation_periods  = 3
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  treat_missing_data  = "breaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]
  dimensions = {
    LoadBalancer = aws_lb.this.arn_suffix
    TargetGroup  = each.value.arn_suffix
  }
}

resource "aws_cloudwatch_metric_alarm" "http_5xx" {
  for_each            = aws_lb_target_group.role
  alarm_name          = "${var.name}-${each.key}-5xx"
  namespace           = "AWS/ApplicationELB"
  metric_name         = "HTTPCode_Target_5XX_Count"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 10
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]
  dimensions = {
    LoadBalancer = aws_lb.this.arn_suffix
    TargetGroup  = each.value.arn_suffix
  }
}

output "alarm_topic_arn" {
  value = aws_sns_topic.alarms.arn
}
