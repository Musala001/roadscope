"""Contact form delivery over SMTP. Credentials come only from .env (SMTP_HOST, SMTP_PORT, SMTP_USER,
SMTP_PASSWORD, SMTP_FROM, CONTACT_TO)."""
from __future__ import annotations

import smtplib
import ssl
from email.message import EmailMessage

from .config import settings


def send_contact(name: str, email: str, organisation: str, message: str) -> None:
    msg = EmailMessage()
    msg["Subject"] = f"RoadScope contact: {name}" + (f" ({organisation})" if organisation else "")
    msg["From"] = settings.smtp_from
    msg["To"] = settings.contact_to
    msg["Reply-To"] = email
    msg.set_content(f"Name: {name}\nEmail: {email}\nOrganisation: {organisation or '-'}\n\n{message}\n")
    ctx = ssl.create_default_context()
    if settings.smtp_port == 465:
        with smtplib.SMTP_SSL(settings.smtp_host, settings.smtp_port, context=ctx, timeout=20) as s:
            if settings.smtp_user:
                s.login(settings.smtp_user, settings.smtp_password)
            s.send_message(msg)
    else:
        with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=20) as s:
            s.starttls(context=ctx)
            if settings.smtp_user:
                s.login(settings.smtp_user, settings.smtp_password)
            s.send_message(msg)
