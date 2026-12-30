"""A mail server for K6: TLS on 465, one user, every mail as a file in /root/mail."""
import base64, os, socketserver, ssl, time

os.makedirs("/root/mail", exist_ok=True)
USER = base64.b64encode(b"\0box\0hunter2 secret").decode()


class Mail(socketserver.StreamRequestHandler):
    def say(self, text):
        self.wfile.write((text + "\r\n").encode())

    def handle(self):
        self.say("220 smtp.people.test ESMTP")
        while line := self.rfile.readline().decode().strip():
            word = line.split()[0].upper()
            if word == "EHLO":
                self.say("250-smtp.people.test\r\n250 AUTH PLAIN")
            elif word == "AUTH":
                self.say("235 ok" if line.split()[-1] == USER else "535 wrong user or password")
            elif word == "DATA":
                self.say("354 go on")
                text = b""
                while (part := self.rfile.readline()) != b".\r\n":
                    text += part
                open(f"/root/mail/{time.time()}.eml", "wb").write(text)
                self.say("250 taken")
            elif word == "QUIT":
                return self.say("221 bye")
            else:
                self.say("250 ok")


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def get_request(self):
        sock, address = super().get_request()
        return context.wrap_socket(sock, server_side=True), address


context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain("/root/mail.crt", "/root/mail.key")
Server(("127.0.0.1", 465), Mail).serve_forever()
