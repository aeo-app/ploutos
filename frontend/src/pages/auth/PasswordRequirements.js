import React, { useEffect, useState } from 'react';
import s from './Auth.module.css';
import { makeStrongPassword } from './strongPassword';

/**
 * Matches the backend's actual Cognito password policy exactly (see
 * infra/cognito.tf's password_policy block) — minimum 8 characters, plus
 * uppercase, lowercase, a number, and a symbol. Previously the frontend
 * only checked length, so a password could pass frontend validation and
 * still fail at Cognito with a confusing, unhandled error.
 */
export const PASSWORD_REQUIREMENTS = [
  { key: 'length', label: 'At least 8 characters', test: (pw) => pw.length >= 8 },
  { key: 'uppercase', label: 'One uppercase letter (A-Z)', test: (pw) => /[A-Z]/.test(pw) },
  { key: 'lowercase', label: 'One lowercase letter (a-z)', test: (pw) => /[a-z]/.test(pw) },
  { key: 'number', label: 'One number (0-9)', test: (pw) => /[0-9]/.test(pw) },
  { key: 'symbol', label: 'One symbol (e.g. ! @ # $ %)', test: (pw) => /[^A-Za-z0-9]/.test(pw) },
];

export function isPasswordValid(password) {
  return PASSWORD_REQUIREMENTS.every(r => r.test(password));
}

export function firstUnmetPasswordRequirement(password) {
  const unmet = PASSWORD_REQUIREMENTS.find(r => !r.test(password));
  return unmet ? unmet.label : null;
}

/** Shown once the password field has been focused/touched, updating live
 * on every keystroke — not just revealed after a failed submit. */
export function PasswordRequirementsChecklist({ password }) {
  return (
    <ul className={s.pwRequirements}>
      {PASSWORD_REQUIREMENTS.map(r => {
        const met = r.test(password);
        return (
          <li key={r.key} className={met ? s.pwReqMet : s.pwReqUnmet}>
            <span className={s.pwReqIcon}>{met ? '✓' : '○'}</span> {r.label}
          </li>
        );
      })}
    </ul>
  );
}

/** "Suggest a strong password": fills the password fields through `onSuggest` and shows the password with a Copy button
 * while the field still holds it. */
export function SuggestPassword({ password, onSuggest, disabled }) {
  const [suggested, setSuggested] = useState('');
  const [copied, setCopied] = useState(false);
  const showing = !!suggested && suggested === password;

  useEffect(() => {
    if (!copied) return undefined;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const suggest = () => {
    const pw = makeStrongPassword();
    setSuggested(pw);
    setCopied(false);
    onSuggest(pw);
  };

  // The clipboard is unavailable outside https; the password text is then selected with one click instead.
  const copy = () => {
    navigator.clipboard?.writeText(suggested).then(() => setCopied(true), () => {});
  };

  return (
    <div className={s.pwSuggest}>
      <button type="button" className={s.pwSuggestLink} onClick={suggest} disabled={disabled}>
        {showing ? 'Suggest another password' : 'Suggest a strong password'}
      </button>
      {showing && (
        <div className={s.pwSuggestBox}>
          <div className={s.pwSuggestRow}>
            <code className={s.pwSuggestValue}>{suggested}</code>
            <button type="button" className={s.pwSuggestCopy} onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
          </div>
          <div className={s.pwSuggestNote}>Save this password somewhere safe. You will need it to log in.</div>
        </div>
      )}
    </div>
  );
}
