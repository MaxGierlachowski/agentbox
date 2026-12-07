# What every hosted box on Hetzner shares (ADR 0015). The boxes themselves are created by the
# control plane's worker through the Hetzner API, not here. Every server it labels
# agentbox-role=box gets this firewall automatically.

terraform {
  required_providers {
    hcloud = {
      source = "hetznercloud/hcloud"
    }
  }
}

variable "name" {
  type = string
}

locals {
  label = { "agentbox-role" = "box" }
  # Hetzner allows only the listed outbound traffic once an outbound rule exists. Everything but
  # SMTP (25, 465, 587): boxes run agents and a browser, they must not send mail directly.
  outbound_tcp = ["1-24", "26-464", "466-586", "588-65535"]
  anywhere     = ["0.0.0.0/0", "::/0"]
}

resource "hcloud_firewall" "boxes" {
  name   = "${var.name}-boxes"
  labels = local.label

  # No inbound rule: nothing reaches a box from outside. It dials out to the edge and relays.

  dynamic "rule" {
    for_each = local.outbound_tcp
    content {
      direction       = "out"
      protocol        = "tcp"
      port            = rule.value
      destination_ips = local.anywhere
    }
  }

  rule {
    direction       = "out"
    protocol        = "udp"
    port            = "1-65535"
    destination_ips = local.anywhere
  }

  rule {
    direction       = "out"
    protocol        = "icmp"
    destination_ips = local.anywhere
  }

  apply_to {
    label_selector = "agentbox-role=box"
  }
}

output "firewall_id" {
  value = hcloud_firewall.boxes.id
}

output "box_labels" {
  description = "Labels the worker must put on every box server."
  value       = local.label
}
