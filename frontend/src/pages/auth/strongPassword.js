// Only symbols that Cognito and the backend's own check (auth_models._validate_password) both accept, and that are easy to type.
// Look-alike characters (I l O 0 1) are left out so the password can be written down and read back.
const SETS = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#$%&*?'];
const LENGTH = 14;

function randomIndex(n) {
  // Rejection sampling: a plain modulo would make some characters more likely than others.
  const limit = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  do {
    crypto.getRandomValues(buf);
  } while (buf[0] >= limit);
  return buf[0] % n;
}

export function makeStrongPassword() {
  const all = SETS.join('');
  const chars = SETS.map(set => set[randomIndex(set.length)]);
  while (chars.length < LENGTH) chars.push(all[randomIndex(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}
