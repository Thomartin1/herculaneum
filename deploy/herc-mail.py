# Sends one plain alert mail through the mailbox in SMTP_URL of the env file: herc-mail.py <env file> <subject> <text>.
# The text carries no secret. Used by herc-update.sh.
import smtplib, sys, urllib.parse
from email.message import EmailMessage

# Values keep no trailing newline or quotes, and an empty line counts as unset.
env = {}
for l in open(sys.argv[1]):
    l = l.strip()
    if not l or l.startswith("#") or "=" not in l:
        continue
    k, v = l.split("=", 1)
    env[k.strip()] = v.strip().strip("\"'")
env = {k: v for k, v in env.items() if v}
u = urllib.parse.urlsplit(env["SMTP_URL"])
msg = EmailMessage()
msg["From"] = env.get("MAIL_FROM") or urllib.parse.unquote(u.username)
msg["To"] = env.get("HERC_NOTIFY") or env.get("HERC_CONTACT", "")
msg["Subject"] = sys.argv[2]
msg.set_content(sys.argv[3] + "\n")
with smtplib.SMTP_SSL(u.hostname, u.port or 465) as s:
    s.login(urllib.parse.unquote(u.username), urllib.parse.unquote(u.password))
    s.send_message(msg)
