#!/bin/bash
# The name and the certificate for door.mjs. Only on a test box: it then trusts this certificate.
set -e
here=$(dirname "$(readlink -f "$0")")
HOST=box.people-test.example.org IP=$(ip -o route get 1.1.1.1 | grep -o 'src [0-9.]*' | cut -d' ' -f2)
mkdir -p /root/ca && cd /root/ca
[ -f door.crt ] || {
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=People test" -keyout ca.key -out ca.crt
  openssl req -newkey rsa:2048 -nodes -subj "/CN=$HOST" -keyout door.key -out door.csr
  openssl x509 -req -in door.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 30 -out door.crt \
    -extfile <(echo "subjectAltName=DNS:$HOST")
} 2>/dev/null
grep -q "$HOST" /etc/hosts || echo "$IP $HOST" >> /etc/hosts
cp ca.crt /usr/local/share/ca-certificates/people-test.crt && update-ca-certificates >/dev/null
cp ca.crt /etc/agentbox/people-test.crt && chmod 644 /etc/agentbox/people-test.crt
mkdir -p /etc/systemd/system/agentbox-config.service.d
printf '[Service]\nEnvironment=NODE_EXTRA_CA_CERTS=/etc/agentbox/people-test.crt\n' > /etc/systemd/system/agentbox-config.service.d/people-test.conf
systemctl daemon-reload && systemctl restart agentbox-config && sleep 4
cd "$here"
NODE_EXTRA_CA_CERTS=/root/ca/ca.crt node door.mjs
