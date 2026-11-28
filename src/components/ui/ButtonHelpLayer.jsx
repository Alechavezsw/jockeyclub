import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { controlName, explainControl, shortControlTitle } from '../../domain/help/actionHelp';

function placePop(rect, pop) {
  const width = Math.min(280, window.innerWidth - 16);
  let left = rect.left;
  left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
  const height = pop?.offsetHeight || 110;
  const below = rect.bottom + 8;
  const top = below + height < window.innerHeight - 8
    ? below
    : Math.max(8, rect.top - height - 8);
  return { top, left, width };
}

const MARKS_KEY = 'jockey-help-marks';

function marksStartVisible() {
  try {
    return localStorage.getItem(MARKS_KEY) !== 'off';
  } catch {
    return true;
  }
}

function isHelpTarget(button) {
  if (!(button instanceof HTMLButtonElement)) return false;
  if (button.classList.contains('action-help-btn') || button.classList.contains('button-help-toggle')) return false;
  if (button.closest('.action-help-pop, .button-help-layer')) return false;
  if (button.closest('[hidden]')) return false;
  return true;
}

function isOnScreen(button) {
  const rect = button.getBoundingClientRect();
  if (rect.width < 8 || rect.height < 8) return null;
  if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) return null;
  const x = Math.min(window.innerWidth - 1, Math.max(1, rect.left + Math.min(18, rect.width / 2)));
  const y = Math.min(window.innerHeight - 1, Math.max(1, rect.top + rect.height / 2));
  const hit = document.elementsFromPoint(x, y).find((el) => !el.closest('.button-help-layer, .action-help-pop'));
  if (!hit || (hit !== button && !button.contains(hit))) return null;
  return rect;
}

export default function ButtonHelpLayer() {
  const hostRef = useRef(null);
  const popRef = useRef(null);
  const openButton = useRef(null);
  const [pop, setPop] = useState(null);
  const [shown, setShown] = useState(marksStartVisible);
  const shownRef = useRef(shown);
  shownRef.current = shown;

  useEffect(() => {
    const host = document.createElement('div');
    host.className = 'button-help-layer';
    document.body.appendChild(host);
    hostRef.current = host;
    const marks = new Map();
    let frame = 0;
    let timer = 0;

    const placeMark = (mark, rect) => {
      const size = 16;
      let left = rect.right - size - 2;
      let top = rect.top + 2;
      if (rect.width < 42) left = Math.min(window.innerWidth - size - 4, rect.right - 8);
      mark.style.top = `${Math.max(2, top)}px`;
      mark.style.left = `${Math.max(2, Math.min(left, window.innerWidth - size - 2))}px`;
    };

    const scan = () => {
      const root = document.querySelector('.app-container');
      if (!root || !host) return;
      try {
      if (!shownRef.current) {
        marks.forEach((mark) => { mark.hidden = true; });
        return;
      }
      const live = new Set();
      root.querySelectorAll('button').forEach((button) => {
        if (!isHelpTarget(button)) return;
        const rect = isOnScreen(button);
        let mark = marks.get(button);
        if (!rect) {
          if (mark) mark.hidden = true;
          return;
        }
        live.add(button);
        if (!mark) {
          mark = document.createElement('button');
          mark.type = 'button';
          mark.className = 'action-help-btn action-help-btn--float';
          mark.textContent = '?';
          mark.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            const name = controlName(button);
            const box = button.getBoundingClientRect();
            openButton.current = button;
            setPop({
              name: shortControlTitle(name),
              text: explainControl(name, button),
              ...placePop(box, null),
            });
          });
          host.appendChild(mark);
          marks.set(button, mark);
        }
        mark.hidden = false;
        mark.setAttribute('aria-label', `Qué significa ${shortControlTitle(controlName(button))}`);
        placeMark(mark, rect);
      });
      marks.forEach((mark, button) => {
        if (!button.isConnected || !live.has(button)) {
          if (!button.isConnected) {
            mark.remove();
            marks.delete(button);
            if (openButton.current === button) {
              openButton.current = null;
              setPop(null);
            }
          } else {
            mark.hidden = true;
          }
        }
      });
      const current = openButton.current;
      if (current && popRef.current) {
        const box = current.getBoundingClientRect();
        if (box.width > 0) {
          const next = placePop(box, popRef.current);
          popRef.current.style.top = `${next.top}px`;
          popRef.current.style.left = `${next.left}px`;
          popRef.current.style.width = `${next.width}px`;
        }
      }
      } catch {
        /* Un botón raro no apaga el resto de los signos. */
      }
    };

    const schedule = () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      frame = requestAnimationFrame(scan);
      timer = setTimeout(scan, 32);
    };

    const onPointer = (event) => {
      const target = event.target;
      if (target?.closest?.('.action-help-btn, .action-help-pop')) return;
      openButton.current = null;
      setPop(null);
    };
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      openButton.current = null;
      setPop(null);
    };

    schedule();
    scan();
    const observer = new MutationObserver(schedule);
    const root = document.querySelector('.app-container');
    if (root) observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'aria-expanded'] });
    window.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    document.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      observer.disconnect();
      window.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey);
      marks.forEach((mark) => mark.remove());
      marks.clear();
      host.remove();
      if (hostRef.current === host) hostRef.current = null;
    };
  }, []);

  const toggleMarks = () => {
    const next = !shownRef.current;
    shownRef.current = next;
    setShown(next);
    try {
      localStorage.setItem(MARKS_KEY, next ? 'on' : 'off');
    } catch {
      /* El aparato no guarda la preferencia; igual vale en esta visita. */
    }
    if (!next) {
      openButton.current = null;
      setPop(null);
      hostRef.current?.querySelectorAll('.action-help-btn--float').forEach((mark) => {
        mark.hidden = true;
      });
      return;
    }
    hostRef.current?.querySelectorAll('.action-help-btn--float').forEach((mark) => {
      mark.hidden = false;
    });
    window.dispatchEvent(new Event('resize'));
  };

  return (
    <>
      <button
        type="button"
        className="button-help-toggle"
        aria-pressed={shown}
        onClick={toggleMarks}
      >
        {shown ? 'Sacar signos' : 'Ver signos'}
      </button>
      {pop && typeof document !== 'undefined' ? createPortal(
        <span
          ref={popRef}
          className="action-help-pop"
          role="note"
          style={{ top: pop.top, left: pop.left, width: pop.width }}
        >
          <strong>{pop.name}</strong>
          <span>{pop.text}</span>
        </span>,
        document.body,
      ) : null}
    </>
  );
}
