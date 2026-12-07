# Route 53 zone, the ALB certificate (app host and the box wildcard), DNS records for both, and SES
# with DKIM for the mail the control plane sends. After the first apply, point the registrar's NS
# records at the `name_servers` output.

variable "domain" {
  description = "Zone apex, e.g. agentbox.example or staging.agentbox.example."
  type        = string
}

variable "alb_dns_name" {
  type = string
}

variable "alb_zone_id" {
  type = string
}

resource "aws_route53_zone" "this" {
  name = var.domain
}

locals {
  app_host   = "app.${var.domain}"
  box_domain = "box.${var.domain}"
}

resource "aws_acm_certificate" "alb" {
  domain_name               = local.app_host
  subject_alternative_names = ["*.${local.box_domain}"]
  validation_method         = "DNS"
  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "alb_validation" {
  for_each = {
    for o in aws_acm_certificate.alb.domain_validation_options : o.domain_name => o
  }
  zone_id         = aws_route53_zone.this.zone_id
  name            = each.value.resource_record_name
  type            = each.value.resource_record_type
  records         = [each.value.resource_record_value]
  ttl             = 300
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "alb" {
  certificate_arn         = aws_acm_certificate.alb.arn
  validation_record_fqdns = [for r in aws_route53_record.alb_validation : r.fqdn]
}

resource "aws_route53_record" "alb" {
  for_each = toset([local.app_host, "*.${local.box_domain}"])
  zone_id  = aws_route53_zone.this.zone_id
  name     = each.key
  type     = "A"
  alias {
    name                   = var.alb_dns_name
    zone_id                = var.alb_zone_id
    evaluate_target_health = false
  }
}

resource "aws_ses_domain_identity" "this" {
  domain = var.domain
}

resource "aws_ses_domain_dkim" "this" {
  domain = aws_ses_domain_identity.this.domain
}

resource "aws_route53_record" "dkim" {
  count   = 3
  zone_id = aws_route53_zone.this.zone_id
  name    = "${aws_ses_domain_dkim.this.dkim_tokens[count.index]}._domainkey.${var.domain}"
  type    = "CNAME"
  ttl     = 600
  records = ["${aws_ses_domain_dkim.this.dkim_tokens[count.index]}.dkim.amazonses.com"]
}

output "zone_id" {
  value = aws_route53_zone.this.zone_id
}

output "name_servers" {
  value = aws_route53_zone.this.name_servers
}

output "certificate_arn" {
  value = aws_acm_certificate_validation.alb.certificate_arn
}

output "app_host" {
  value = local.app_host
}

output "box_domain" {
  value = local.box_domain
}
