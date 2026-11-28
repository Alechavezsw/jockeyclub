import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { actionHelpText, hasActionHelp } from '../../domain/help/actionHelp';

const bus = new EventTarget();
const MARKS_KEY = 'jockey-help-marks';

function marksStartVisible() {
  try {
    return localStorage.getItem(MARKS_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function HelpMarksToggle() {
  const [shown, setShown] = useState(marksStartVisible);

  useLayoutEffect(() => {
    document.documentElement.classList.toggle('help-marks-off', !shown);
    if (!shown) bus.dispatchEvent(new Event('hide'));
    return () => document.documentElement.classList.remove('help-marks-off');
  }, [shown]);

  const label = shown ? 'Sacar signos' : 'Ver signos';
  return (
    <button
      type="button"
      className="button-help-toggle"
      aria-pressed={shown}
      aria-label={label}
      onClick={() => {
        const next = !shown;
        setShown(next);
        try {
          localStorage.setItem(MARKS_KEY, next ? 'on' : 'off');
        } catch {
          /* El aparato no guarda la preferencia. */
        }
      }}
    >
      {label}
    </button>
  );
}

function placePop(button, pop) {
  const rect = button.getBoundingClientRect();
  const width = Math.min(280, window.innerWidth - 16);
  let left = rect.left + rect.width / 2 - width / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
  const height = pop?.offsetHeight || 96;
  const below = rect.bottom + 8;
  const top = below + height < window.innerHeight - 8
    ? below
    : Math.max(8, rect.top - height - 8);
  return { top, left, width };
}

export function HelpSlot({ className = '', helpId, helpLabel, inline = false, children }) {
  const show = hasActionHelp(helpId);
  return (
    <div className={`help-slot${inline ? ' is-inline' : ''}${show ? ' has-help' : ''}${className ? ` ${className}` : ''}`}>
      {children}
      {show ? <ActionHelp id={helpId} label={helpLabel} /> : null}
    </div>
  );
}

export default function ActionHelp({ id, label, text }) {
  const body = text || actionHelpText(id);
  const title = label || 'Esto';
  const uid = useId();
  const btnRef = useRef(null);
  const popRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [box, setBox] = useState(null);

  useEffect(() => {
    const onOpen = (event) => {
      if (event.detail !== uid) setOpen(false);
    };
    const onHide = () => setOpen(false);
    bus.addEventListener('open', onOpen);
    bus.addEventListener('hide', onHide);
    return () => {
      bus.removeEventListener('open', onOpen);
      bus.removeEventListener('hide', onHide);
    };
  }, [uid]);

  useLayoutEffect(() => {
    if (!open) return undefined;
    const place = () => {
      if (!btnRef.current) return;
      setBox(placePop(btnRef.current, popRef.current));
    };
    place();
    const onDoc = (event) => {
      const target = event.target;
      if (btnRef.current?.contains(target) || popRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDoc);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      document.removeEventListener('pointerdown', onDoc);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  if (!body) return null;

  return (
    <span className="action-help">
      <button
        ref={btnRef}
        type="button"
        className="action-help-btn"
        aria-label={`Qué significa ${title}`}
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation();
          event.preventDefault();
          setOpen((current) => {
            const next = !current;
            if (next) bus.dispatchEvent(new CustomEvent('open', { detail: uid }));
            return next;
          });
        }}
      >
        ?
      </button>
      {open && typeof document !== 'undefined' ? createPortal(
        <span
          ref={popRef}
          className="action-help-pop"
          role="note"
          style={box
            ? { top: box.top, left: box.left, width: box.width }
            : { top: 0, left: 8, width: 280, visibility: 'hidden' }}
        >
          <strong>{title}</strong>
          <span>{body}</span>
        </span>,
        document.body,
      ) : null}
    </span>
  );
}
