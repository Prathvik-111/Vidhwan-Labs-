"""Local SMTP server for the real-stack test: accepts mail on 127.0.0.1:1025 and saves each message as JSON."""
import email
import email.policy
import json
import pathlib
import sys
import time

from aiosmtpd.controller import Controller

OUT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "inbox")
OUT.mkdir(parents=True, exist_ok=True)


class Handler:
    async def handle_DATA(self, server, session, envelope):
        msg = email.message_from_bytes(envelope.content, policy=email.policy.default)
        text = msg.get_body(preferencelist=("plain",))
        html = msg.get_body(preferencelist=("html",))
        record = {
            "at": time.time(), "mailFrom": envelope.mail_from, "rcptTos": envelope.rcpt_tos,
            "from": str(msg["From"]), "to": str(msg["To"]), "subject": str(msg["Subject"]),
            "text": text.get_content() if text else "", "html": html.get_content() if html else "",
        }
        (OUT / f"{time.time_ns()}.json").write_text(json.dumps(record, indent=1))
        print("received", record["to"], record["subject"], flush=True)
        return "250 OK"


controller = Controller(Handler(), hostname="127.0.0.1", port=1025)
controller.start()
print("smtp sink on 127.0.0.1:1025 ->", OUT, flush=True)
try:
    while True:
        time.sleep(3600)
except KeyboardInterrupt:
    controller.stop()
