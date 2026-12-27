// Outgoing mail: the link that opens the page where a password is chosen, and mails to the operator and to owners about reports and takedowns. SMTP_URL is for example smtps://user:password@smtp.example.com:465
import nodemailer from 'nodemailer';

export function createMailer(url, from) {
  const transport = nodemailer.createTransport(url);
  return async ({ to, subject, text, replyTo }) => { await transport.sendMail({ from, to, subject, text, ...(replyTo ? { replyTo } : {}) }); };
}
