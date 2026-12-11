import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import type { Theme } from '@/hooks/use_theme';
import { Icon } from '@/components/ui/Icon';
import './styles/adminDialogs.css';

type DialogField = {
  key: string;
  label: string;
  value?: string;
  required?: boolean;
  readonly?: boolean;
  minLength?: number;
  maxLength?: number;
  max?: string;
  min?: string;
  pattern?: string;
  type?: 'text'|'email'|'password';
  autocomplete?: string;
  passwordToggle?: boolean;
  options?: string[] | Array<{value:string;label:string}>;
  multiline?: boolean;
  section?: 'details'|'confirmation';
};
type DialogValues = Record<string, string>;
type DialogRequest = {
  title: string;
  message?: string;
  confirmLabel?: string;
  destructive?: boolean;
  compact?: boolean;
  confirmDisabled?: (values:DialogValues)=>boolean;
  confirmIcon?: 'delete';
  fields: DialogField[];
  validate?: (values:DialogValues)=>string|null;
  resolve: (result: DialogValues | null) => void;
};
const EVENT = 'miih:admin-dialog';
function requestDialog(options: Omit<DialogRequest, 'resolve'>): Promise<DialogValues | null> {
  return new Promise((resolve) => {
    window.dispatchEvent(new CustomEvent<DialogRequest>(EVENT, { detail: { ...options, resolve } }));
  });
}
export async function adminConfirm(message: string, title = 'Confirm action', destructive = false): Promise<boolean> {
  return (await requestDialog({ title, message, confirmLabel: 'Confirm', destructive, fields: [] })) !== null;
}
export async function adminPrompt(message: string, initial = '', required = true): Promise<string | null> {
  const result = await requestDialog({ title: message, confirmLabel: 'Continue', fields: [{ key: 'value', label: message, value: initial, required }] });
  return result === null ? null : result.value;
}
export function adminFormDialog(title: string, fields: DialogField[], message?: string): Promise<DialogValues | null> {
  return requestDialog({ title, fields, message, confirmLabel: 'Continue' });
}
export function adminValidatedFormDialog(
  title: string,
  fields: DialogField[],
  validate: (values:DialogValues)=>string|null,
  options: {
    message?:string;
    confirmLabel?:string;
    destructive?:boolean;
    compact?:boolean;
    confirmDisabled?: (values:DialogValues)=>boolean;
    confirmIcon?: 'delete';
  } = {},
): Promise<DialogValues | null> {
  return requestDialog({
    title,
    fields,
    validate,
    message: options.message,
    confirmLabel: options.confirmLabel ?? 'Continue',
    destructive: options.destructive,
    compact: options.compact,
    confirmDisabled: options.confirmDisabled,
    confirmIcon: options.confirmIcon,
  });
}

export function AdminDialogHost({theme}:{theme:Theme}) {
  const [dialog, setDialog] = useState<DialogRequest | null>(null);
  const [values, setValues] = useState<DialogValues>({});
  const [validationError, setValidationError] = useState('');
  const [visiblePasswords, setVisiblePasswords] = useState<Set<string>>(new Set());
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const current = useRef<DialogRequest | null>(null);

  useEffect(() => {
    function onRequest(event: Event) {
      const next = (event as CustomEvent<DialogRequest>).detail;
      if (current.current) {
        next.resolve(null);
        return;
      }
      current.current = next;
      previousFocus.current = document.activeElement as HTMLElement | null;
      setValues(Object.fromEntries(next.fields.map((f) => [f.key, f.value ?? ''])));
      setValidationError('');
      setVisiblePasswords(new Set());
      setDialog(next);
    }
    window.addEventListener(EVENT, onRequest);
    return () => {
      window.removeEventListener(EVENT, onRequest);
      current.current?.resolve(null);
      current.current = null;
    };
  }, []);

  useEffect(() => {
    if (!dialog) return;
    const app = document.querySelector<HTMLElement>('.miih-admin');
    const wasInert = app?.inert ?? false;
    const originalOverflow = document.documentElement.style.overflow;
    if (app) app.inert = true;
    document.documentElement.style.overflow = 'hidden';
    const frame = window.requestAnimationFrame(() => {
      dialogRef.current?.querySelector<HTMLElement>('input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled])')?.focus();
    });
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        finish(null);
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusables = Array.from(dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'));
      if (!focusables.length) return;
      const first = focusables[0], last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', onKey, true);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKey, true);
      if (app) app.inert = wasInert;
      document.documentElement.style.overflow = originalOverflow;
      previousFocus.current?.focus();
    };
    // finish resolves the promise and closes the modal immediately.
    function finish(result: DialogValues | null) {
      current.current?.resolve(result);
      current.current = null;
      setDialog(null);
    }
  }, [dialog]);

  function finish(result: DialogValues | null) {
    current.current?.resolve(result);
    current.current = null;
    setDialog(null);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dialog) return;
    if (dialog.fields.some((f) => f.required && !values[f.key]?.trim())) return;
    const error = dialog.validate?.(values);
    if (error) {
      setValidationError(error);
      return;
    }
    finish(values);
  }
  if (!dialog) return null;
  return createPortal(
    <div className="miih-app-dialog-overlay" data-admin-theme={theme} role="presentation">
      <div ref={dialogRef} className={`miih-app-dialog${dialog.compact?' miih-app-dialog-compact':''}${dialog.confirmIcon==='delete'?' miih-app-dialog-delete':''}`} role="dialog" aria-modal="true" aria-labelledby="miih-dialog-title" aria-describedby={dialog.message ? 'miih-dialog-description' : undefined}>
        <div className="miih-app-dialog-heading">
          <div><span>ZEAI · ADMIN WORKSPACE</span><h2 id="miih-dialog-title">{dialog.title}</h2></div>
          <button type="button" className="miih-app-dialog-close" aria-label="Cancel and close" onClick={() => finish(null)}>×</button>
        </div>
        <form onSubmit={submit}>
          <div className="miih-app-dialog-body">
            {dialog.message && <p className="miih-app-dialog-description" id="miih-dialog-description">{dialog.message}</p>}
            {dialog.confirmIcon==='delete' && <div className="miih-app-dialog-delete-warning" aria-hidden="true"><span>!</span><p>This action is permanent and cannot be undone.</p></div>}
            <div className="miih-app-dialog-fields">
            {dialog.fields.map((field) => <label key={field.key} className={field.section ? `miih-app-dialog-field-${field.section}` : undefined}>
              <span>{field.label}{field.required && ' *'}</span>
              {field.options ? <select value={values[field.key] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [field.key]: e.target.value }))} required={field.required}>
                  {field.options.map((option) => {
                    const value = typeof option === 'string' ? option : option.value;
                    const label = typeof option === 'string' ? option : option.label;
                    return <option key={value} value={value}>{label}</option>;
                  })}
              </select> : field.multiline ? <textarea rows={3} value={values[field.key] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [field.key]: e.target.value }))} required={field.required} readOnly={field.readonly}/>
                  : <div className={field.passwordToggle ? 'miih-app-dialog-password' : undefined}>
                    <input
                      type={field.passwordToggle && visiblePasswords.has(field.key) ? 'text' : field.type ?? 'text'}
                      value={values[field.key] ?? ''}
                      onChange={(e) => {
                        setValues((v) => ({ ...v, [field.key]: e.target.value }));
                        if (validationError) setValidationError('');
                      }}
                      required={field.required}
                      readOnly={field.readonly}
                      minLength={field.minLength}
                      maxLength={field.maxLength}
                      min={field.min}
                      max={field.max}
                      pattern={field.pattern}
                      autoComplete={field.autocomplete}
                    />
                    {field.passwordToggle && <button
                      type="button"
                      aria-label={`${visiblePasswords.has(field.key) ? 'Hide' : 'Show'} ${field.label.toLowerCase()}`}
                      aria-pressed={visiblePasswords.has(field.key)}
                      onClick={() => setVisiblePasswords((current) => {
                        const next = new Set(current);
                        if (next.has(field.key)) next.delete(field.key);
                        else next.add(field.key);
                        return next;
                      })}
                    ><Icon name={visiblePasswords.has(field.key)?'eyeOff':'eye'} /></button>}
                  </div>}
            </label>)}
            </div>
            {validationError && <p className="miih-app-dialog-error" role="alert">{validationError}</p>}
          </div>
          <div className="miih-app-dialog-actions">
            <button className="miih-app-dialog-cancel" type="button" onClick={() => finish(null)}>Cancel</button>
            <button
              className={dialog.destructive ? 'miih-app-dialog-danger' : 'miih-app-dialog-confirm'}
              type="submit"
              aria-label={dialog.confirmLabel ?? 'Confirm'}
              disabled={dialog.confirmDisabled?.(values) ?? false}
            >
              {dialog.confirmIcon==='delete' && <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 7h16M9 7V4.8c0-.44.36-.8.8-.8h4.4c.44 0 .8.36.8.8V7m-8.5 0 .75 12.1c.04.51.47.9.98.9h8.54c.51 0 .94-.39.98-.9L18.5 7M10 11v5m4-5v5" /></svg>}
              <span>{dialog.confirmLabel ?? 'Confirm'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>, document.body
  );
}
