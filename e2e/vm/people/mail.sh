#!/usr/bin/env bash
# Starts mailbox.py as smtp.people.test and has the box trust its certificate.
set -euo pipefail
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj /CN=smtp.people.test -addext subjectAltName=DNS:smtp.people.test \
  -keyout /root/mail.key -out /root/mail.crt 2>/dev/null
install -m 0644 /root/mail.crt /etc/agentbox-mail-test.crt
grep -q smtp.people.test /etc/hosts || echo "127.0.0.1 smtp.people.test" >> /etc/hosts
systemctl stop people-mail 2>/dev/null || true
systemd-run --unit people-mail --collect python3 "$(dirname "$(readlink -f "$0")")/mailbox.py"
mkdir -p /etc/systemd/system/agentbox-config.service.d
printf '[Service]\nEnvironment=NODE_EXTRA_CA_CERTS=/etc/agentbox-mail-test.crt\n' > /etc/systemd/system/agentbox-config.service.d/mail-test.conf
systemctl daemon-reload && systemctl restart agentbox-config
