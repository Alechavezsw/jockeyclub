import { useEffect, useState } from 'react';
import JevChatDesk from './JevChatDesk';
import { JEV_FLOAT_EVENT } from './jevFloatBus';

export default function JevFloatChat({
  brief = {},
  members = [],
  poolSettings = {},
  goToTab,
  onAct,
  operatorName = '',
  operatorRole = '',
}) {
  const [open, setOpen] = useState(false);
  const [seed, setSeed] = useState('');

  useEffect(() => {
    const onOpen = (event) => {
      setOpen(true);
      const ask = String(event.detail?.ask || '');
      if (ask) setSeed(ask);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener(JEV_FLOAT_EVENT, onOpen);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener(JEV_FLOAT_EVENT, onOpen);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  return (
    <div className="jev-float">
      <div className="jev-float-panel" id="jev-float-panel" hidden={!open}>
        <JevChatDesk
          layout="float"
          active={open}
          brief={brief}
          members={members}
          poolSettings={poolSettings}
          goToTab={goToTab}
          onAct={onAct}
          seedAsk={seed}
          operatorName={operatorName}
          operatorRole={operatorRole}
          onClose={() => setOpen(false)}
        />
      </div>
      {open ? null : (
        <button
          type="button"
          className="jev-float-launch"
          aria-expanded={false}
          aria-label="Abrir IA"
          aria-controls="jev-float-panel"
          onClick={() => setOpen(true)}
        >
          <b>IA</b>
        </button>
      )}
    </div>
  );
}
