// What the user may fill in as the contact that goes with every market lookup: a web page or an e-mail address. It
// stands in a comment in the User-Agent header, "LUDYN/1.2.3 (<contact>)", so only visible ASCII is taken, without
// what would end the comment or the header: no space, no line break or other control character, no brackets, no
// quotes, no backslash.

export const CONTACT_MAX = 200;

const VISIBLE = /^[\x21-\x7e]+$/;
const BREAKS_OUT = /[()<>"\\]/;
/** A name with a dot in it: somebody outside this computer has to be able to reach it. */
const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
const MAILBOX = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i;

export function isContact(text: string): boolean {
  if (text.length > CONTACT_MAX || !VISIBLE.test(text) || BREAKS_OUT.test(text)) return false;
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      return url.username === '' && url.password === '' && HOST.test(url.hostname);
    } catch {
      return false;
    }
  }
  const [mailbox, host, ...more] = text.split('@');
  return more.length === 0 && MAILBOX.test(mailbox!) && host !== undefined && HOST.test(host);
}
