// Outgoing mail, only used for sign-in links. SMTP_URL is for example smtps://user:password@smtp.example.com:465
import nodemailer from 'nodemailer';

export function createMailer(url, from) {
  const transport = nodemailer.createTransport(url);
  return async ({ to, subject, text }) => { await transport.sendMail({ from, to, subject, text }); };
}
