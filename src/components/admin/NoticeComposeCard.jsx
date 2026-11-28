import { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, ImagePlus, Mail, MessageSquare, Search, Send, Sparkles, Users, UserRound, X } from 'lucide-react';
import { askJevCompose } from '../../data/jevChat';
import { repos } from '../../data/bootstrap';
import { signAlertImage, uploadAlertImage } from '../../data/storage';
import { isSupabaseConfigured } from '../../lib/supabase';
import {
  createMessage,
  MAILBOX,
  recipientLabel,
} from '../../domain/messaging/messages';
import {
  mailAudienceCount,
  noticeConfirmLine,
} from '../../domain/messaging/clubNotice';
import {
  clubMailMemberHits,
  clubMailMemberQuery,
  clubMailSearchMissMessage,
  presentMemberPicker,
} from '../../domain/messaging/clubMailSearch';
import { filterMembersForBalances } from '../../domain/accounting/memberBalances';
import {
  mergeMembersById,
  rankMemberSearchHit,
} from '../../domain/members/households';

const MAIL_REASONS = {
  recipient: 'Entra en el envío',
  shared: 'Comparte el correo; sale una sola vez',
  missing: 'Sin correo',
  alias: 'Alias excluido',
  baja: 'Baja vigente',
  'not-operational': 'No está operativo',
};

export function MailSendMeter({ run, onDismiss, onSeeSent, anchor = false, compact = false }) {
  if (!run) return null;
  const sent = Number(run.sent) || 0;
  const failed = Number(run.failed) || 0;
  const total = Number(run.total) || 0;
  const doneCount = sent + failed;
  const percent = run.status === 'done' || run.status === 'error'
    ? 100
    : (total > 0 ? Math.max(6, Math.min(100, Math.round((doneCount / total) * 100))) : null);
  const title = run.status === 'done'
    ? 'Terminó el envío'
    : run.status === 'error'
      ? 'El envío se cortó'
      : 'Enviando mails';
  const detail = total > 0
    ? `${doneCount} de ${total}`
    : `${sent} enviado${sent === 1 ? '' : 's'}`;
  return (
    <div
      id={anchor ? 'ops-mail-run' : undefined}
      className={`ops-mail-run is-${run.status || 'sending'}`}
      role="status"
      aria-live="polite"
    >
      <div className="ops-mail-run-head">
        <span className="ops-mail-run-mark" aria-hidden="true">
          {run.status === 'done' ? <Check size={16} /> : <Mail size={16} />}
        </span>
        <div>
          <strong>{title}</strong>
          <p>
            {run.subject ? `${run.subject} · ` : ''}
            {detail}
            {failed ? ` · ${failed} no ${failed === 1 ? 'salió' : 'salieron'}` : ''}
            {run.note ? ` · ${run.note}` : ''}
          </p>
        </div>
      </div>
      <div className="ops-mail-run-track" aria-hidden="true">
        <span
          className={`ops-mail-run-fill${percent == null ? ' is-unknown' : ''}`}
          style={percent == null ? undefined : { width: `${percent}%` }}
        />
      </div>
      {run.message ? <p className="ops-mail-run-error">{run.message}</p> : null}
      {compact || run.status === 'sending' ? null : (
        <div className="ops-mail-run-actions">
          {run.status === 'done' && typeof onSeeSent === 'function' ? (
            <button type="button" className="btn btn-secondary btn-sm" onClick={onSeeSent}>
              Ver enviados
            </button>
          ) : null}
          <button type="button" className="btn btn-primary btn-sm" onClick={onDismiss}>
            Entendido
          </button>
        </div>
      )}
    </div>
  );
}

const EMPTY_PICK = {
  firstName: '',
  lastName: '',
  dni: '',
  memberNumber: '',
  familyId: '',
};

function remoteNeedle(query, pick) {
  const parsed = clubMailMemberQuery(query);
  if (parsed.kind === 'number') return parsed.canonical;
  if (parsed.kind === 'text') return parsed.text;
  const nro = clubMailMemberQuery(String(pick.memberNumber || '').trim());
  if (nro.kind === 'number') return nro.canonical;
  if (nro.kind === 'text') return nro.text;
  const dni = String(pick.dni || '').replace(/\D/g, '');
  if (dni) return dni;
  const name = [pick.lastName, pick.firstName].map((part) => String(part || '').trim()).filter(Boolean).join(' ');
  if (name) return name;
  return String(pick.familyId || '').trim();
}

export default function NoticeComposeCard({
  members = [],
  onSendMessage,
  senderName = 'Administración Jockey Club',
  replyToId = '',
  channel = 'both',
  onSent,
  mailRun = null,
  onRunChange,
}) {
  const [audience, setAudience] = useState('all');
  const [sendDm, setSendDm] = useState(channel !== 'mail');
  const [sendMail, setSendMail] = useState(channel !== 'dm');
  const [recipientId, setRecipientId] = useState('');
  const [memberQuery, setMemberQuery] = useState('');
  const [memberPick, setMemberPick] = useState(EMPTY_PICK);
  const [remoteHits, setRemoteHits] = useState([]);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [subject, setSubject] = useState('');
  const [content, setContent] = useState('');
  const [aiPrompt, setAiPrompt] = useState('');
  const [confirmMass, setConfirmMass] = useState(false);
  const [preview, setPreview] = useState(null);
  const [showLetter, setShowLetter] = useState(false);
  const [photos, setPhotos] = useState([]);
  const [confirmSend, setConfirmSend] = useState(false);
  const [lookupQuery, setLookupQuery] = useState('');
  const [lookupHits, setLookupHits] = useState([]);
  const [lookupNote, setLookupNote] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [showAdvancedPick, setShowAdvancedPick] = useState(false);

  useEffect(() => {
    if (channel === 'mail') {
      setSendDm(false);
      setSendMail(true);
    } else if (channel === 'dm') {
      setSendDm(true);
      setSendMail(false);
    }
  }, [channel]);

  useEffect(() => {
    if (!replyToId) return;
    setAudience('one');
    setRecipientId(replyToId);
    setConfirmMass(false);
  }, [replyToId]);

  const mailCounts = useMemo(() => mailAudienceCount(members), [members]);
  const directory = useMemo(
    () => mergeMembersById(members, remoteHits),
    [members, remoteHits],
  );

  useEffect(() => {
    const needle = remoteNeedle(memberQuery, memberPick);
    const digits = needle.replace(/\D/g, '');
    const enough = needle.length >= 2 || digits.length >= 3;
    if (!enough || !isSupabaseConfigured) {
      setRemoteHits([]);
      setRemoteBusy(false);
      return undefined;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setRemoteBusy(true);
      repos.searchMembersDirectory(needle, { limit: 40 })
        .then((rows) => {
          if (!cancelled) setRemoteHits(rows || []);
        })
        .catch(() => {
          if (!cancelled) setRemoteHits([]);
        })
        .finally(() => {
          if (!cancelled) setRemoteBusy(false);
        });
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [memberQuery, memberPick]);

  const filteredMembers = useMemo(() => {
    const q = memberQuery.trim();
    const structured = Boolean(
      memberPick.firstName
      || memberPick.lastName
      || memberPick.dni
      || memberPick.memberNumber
      || memberPick.familyId,
    );
    if (!q && !structured) return directory.slice(0, 8);
    const fields = {
      firstName: memberPick.firstName,
      lastName: memberPick.lastName,
      dni: memberPick.dni,
      memberNumber: '',
      familyId: memberPick.familyId,
      status: 'all',
      query: '',
    };
    const apply = (rows) => {
      let list = filterMembersForBalances(rows, fields);
      if (String(memberPick.memberNumber || '').trim()) {
        list = clubMailMemberHits(list, memberPick.memberNumber);
      }
      if (q) list = clubMailMemberHits(list, q);
      return list;
    };
    const local = apply(directory);
    const seen = new Set(local.map((row) => String(row.memberId || '')));
    const extra = (q || String(memberPick.memberNumber || '').trim())
      ? apply(remoteHits).filter((row) => {
        const id = String(row.memberId || '');
        return id && !seen.has(id);
      })
      : [];
    const rankSource = q || memberPick.memberNumber;
    const parsedRank = clubMailMemberQuery(rankSource);
    const rankQuery = parsedRank.kind === 'number' ? parsedRank.canonical : rankSource;
    return [...local, ...extra]
      .toSorted((a, b) => rankMemberSearchHit(a, rankQuery) - rankMemberSearchHit(b, rankQuery))
      .slice(0, 16);
  }, [directory, memberPick, memberQuery, remoteHits]);

  const selectedLabel = recipientId ? recipientLabel(recipientId, directory) : '';
  const selectedMember = directory.find((m) => m.memberId === recipientId) || null;
  const selectedCard = selectedMember ? presentMemberPicker(selectedMember) : null;
  const selectedHasMail = Boolean(selectedCard?.hasDeliverableMail);
  const channels = [sendDm ? 'mensaje interno' : '', sendMail ? 'mail' : ''].filter(Boolean).join(' y ');
  const confirmLine = noticeConfirmLine({
    audience,
    sendDm,
    sendMail,
    mailCount: mailCounts.withMail,
    memberName: selectedLabel,
  });

  const resetOk = (text) => {
    setOk(text);
    window.setTimeout(() => setOk(''), 4000);
  };

  const draftWithGemini = async () => {
    setError('');
    setOk('');
    const prompt = aiPrompt.trim();
    const draft = [subject.trim(), content.trim()].filter(Boolean).join('\n\n');
    if (!prompt && !draft) {
      setError('Decile a la IA de qué se trata, o escribí un borrador para que lo mejore.');
      return;
    }
    setBusy('ai');
    try {
      const drafted = await askJevCompose({
        prompt,
        audience,
        channels: channels || 'mensaje interno y mail',
        draft,
        memberName: selectedLabel,
      });
      setSubject(drafted.subject);
      setContent(drafted.body);
      setConfirmMass(false);
      setPreview(null);
      setConfirmSend(false);
      setShowLetter(false);
    } catch (err) {
      setError(err?.message || 'La IA no pudo redactar.');
    } finally {
      setBusy('');
    }
  };

  const dropReview = () => {
    setPreview(null);
    setShowLetter(false);
    setConfirmSend(false);
    setConfirmMass(false);
  };

  const mailImageUrls = async () => {
    const urls = [];
    for (const photo of photos) {
      if (photo.url) {
        urls.push(photo.url);
        continue;
      }
      const uploaded = photo.path
        ? { path: photo.path }
        : await uploadAlertImage(photo.file, { folder: 'mail' });
      const url = await signAlertImage(uploaded.path, 60 * 60 * 24 * 30);
      if (!url) throw new Error('No se pudo preparar la foto para el correo.');
      photo.path = uploaded.path;
      photo.url = url;
      urls.push(url);
    }
    setPhotos((current) => current.map((item) => {
      const match = photos.find((photo) => photo.preview === item.preview);
      return match?.url ? { ...item, path: match.path, url: match.url } : item;
    }));
    return urls;
  };

  const reviewAudience = async () => {
    setError('');
    setOk('');
    if (!subject.trim() || !content.trim()) {
      setError('Completá asunto y mensaje antes de revisar.');
      return;
    }
    if (audience === 'one' && !recipientId) {
      setError('Elegí un socio.');
      return;
    }
    setBusy('review');
    try {
      const images = await mailImageUrls();
      const data = await repos.previewClubMail({
        subject: subject.trim(),
        text: content.trim(),
        audience,
        memberNumber: audience === 'one' ? recipientId : '',
        images,
      });
      setPreview(data);
      setShowLetter(true);
      setConfirmSend(false);
      setLookupHits([]);
    } catch (err) {
      setPreview(null);
      setError(err?.message || 'No se pudo revisar los destinatarios.');
    } finally {
      setBusy('');
    }
  };

  const acknowledgeHold = async () => {
    if (!preview?.holdCampaignId) return;
    setBusy('hold');
    setError('');
    try {
      await repos.acknowledgeClubMailHold(preview.holdCampaignId);
      setPreview((current) => (current ? { ...current, holdCampaignId: null } : current));
      setOk('Quedó la constancia. No se reenvió ningún correo.');
    } catch (err) {
      setError(err?.message || 'No se pudo dejar constancia.');
    } finally {
      setBusy('');
    }
  };

  const lookupMember = async () => {
    const parsed = clubMailMemberQuery(lookupQuery);
    if (parsed.kind === 'empty' || parsed.text.length < 2) return;
    setBusy('lookup');
    setError('');
    setLookupNote('');
    try {
      const data = await repos.lookupClubMailMember(parsed.kind === 'number' ? parsed.canonical : parsed.text);
      const hits = data?.hits || [];
      setLookupHits(hits);
      setLookupNote(hits.length ? '' : (data?.message || clubMailSearchMissMessage(parsed)));
    } catch (err) {
      setLookupHits([]);
      setLookupNote('');
      setError(err?.message || 'No se pudo buscar ese socio.');
    } finally {
      setBusy('');
    }
  };

  const handleSend = async (e) => {
    e.preventDefault();
    setError('');
    setOk('');
    if (!sendDm && !sendMail) {
      setError('Elegí mensaje interno, mail, o los dos.');
      return;
    }
    if (audience === 'one' && !recipientId) {
      setError('Elegí un socio.');
      return;
    }
    if (!subject.trim() || !content.trim()) {
      setError('Completá asunto y mensaje.');
      return;
    }
    if (sendMail && audience === 'one' && !selectedHasMail) {
      setError(sendDm
        ? 'Ese socio no tiene un mail real. Mandá solo el mensaje interno, o cargá el correo en la ficha.'
        : 'Ese socio no tiene un mail real. Cargá el correo en la ficha.');
      return;
    }
    if (sendMail && !preview?.previewId) {
      setError('Revisá los destinatarios antes de enviar.');
      return;
    }
    if (sendMail && preview?.holdCampaignId) {
      setError('Hay un envío en duda. Dejá constancia de esa revisión antes de mandar otro.');
      return;
    }
    if (sendMail && !confirmSend) {
      setError('Mirá el correo y confirmá el envío.');
      return;
    }
    if (audience === 'all' && !sendMail && !confirmMass) {
      setConfirmMass(true);
      return;
    }

    setBusy('send');
    const mailTotal = sendMail
      ? (Number(preview?.counts?.recipients) || (audience === 'one' ? 1 : 0))
      : 0;
    const mailSubject = subject.trim();
    const publishRun = (patch) => {
      if (typeof onRunChange === 'function') onRunChange(patch);
    };
    if (sendMail) {
      publishRun({
        status: 'sending',
        sent: 0,
        failed: 0,
        total: mailTotal,
        subject: mailSubject,
      });
    }
    try {
      const bits = [];
      if (sendDm) {
        const msg = createMessage({
          sender: senderName,
          senderId: MAILBOX.OPERATIONS,
          recipientId: audience === 'one' ? recipientId : MAILBOX.ALL_MEMBERS,
          subject,
          content,
          meta: { kind: 'club_notice', mail: sendMail },
        });
        if (typeof onSendMessage === 'function') await onSendMessage(msg);
        bits.push(audience === 'one' ? 'mensaje interno' : 'mensaje interno a todos');
      }
      if (sendMail) {
        let mailed;
        let lastSent = 0;
        let lastFailed = 0;
        try {
          const images = await mailImageUrls();
          mailed = await repos.sendClubMailCampaign({
            subject: subject.trim(),
            text: content.trim(),
            audience,
            memberNumber: audience === 'one' ? recipientId : '',
            previewId: preview?.previewId,
            images,
            onProgress: ({ sent, failed }) => {
              lastSent = Number(sent) || 0;
              lastFailed = Number(failed) || 0;
              publishRun({
                status: 'sending',
                sent: lastSent,
                failed: lastFailed,
                total: mailTotal,
                subject: mailSubject,
              });
            },
          });
        } catch (err) {
          const detail = err?.message || 'el mail no salió';
          publishRun({
            status: 'error',
            sent: lastSent,
            failed: lastFailed,
            total: mailTotal,
            subject: mailSubject,
            message: detail,
            note: bits.length ? 'El mensaje interno sí salió.' : '',
          });
          throw new Error(
            bits.length ? `El mensaje interno salió. El mail no: ${detail}` : detail,
            { cause: err },
          );
        }
        publishRun({
          status: 'done',
          sent: mailed.sent,
          failed: mailed.failed || 0,
          total: mailTotal || mailed.sent + (mailed.failed || 0),
          subject: mailSubject,
          note: bits.some((bit) => bit.includes('mensaje interno')) ? 'El mensaje interno también salió.' : '',
        });
      }
      setSubject('');
      setContent('');
      setPhotos((current) => {
        current.forEach((photo) => URL.revokeObjectURL(photo.preview));
        return [];
      });
      setAiPrompt('');
      setConfirmMass(false);
      if (!sendMail) resetOk(`Enviado: ${bits.join(' · ')}.`);
      if (typeof onSent === 'function') onSent({ mail: sendMail, dm: sendDm });
    } catch (err) {
      setError(err?.message || 'No se pudo enviar.');
    } finally {
      setBusy('');
    }
  };

  const channelTone = channel === 'mail' ? 'mail' : channel === 'dm' ? 'md' : 'both';
  const channelTitle = channel === 'mail' ? 'Nuevo mail' : channel === 'dm' ? 'Nuevo MD' : 'Comunicado';
  const channelLead = channel === 'mail'
    ? 'Sale por correo a un socio o a todo el padrón con mail real.'
    : channel === 'dm'
      ? 'Queda en la bandeja interna de la app del socio.'
      : 'Mensaje interno, mail, o los dos.';
  const destStep = channel === 'both' ? '2' : '1';
  const msgStep = channel === 'both' ? '3' : '2';

  return (
    <div id="ops-compose-form" className={`glass-card fade-in ops-notice ops-notice--${channelTone}`}>
      <div className="ops-notice-head">
        <span className={`ops-notice-mark ops-notice-mark--${channelTone}`} aria-hidden="true">
          {channel === 'dm' ? <MessageSquare size={20} /> : <Mail size={20} />}
        </span>
        <div>
          <p className="ops-notice-kicker">Redactar y enviar</p>
          <h3 className="serif-font ops-notice-title">{channelTitle}</h3>
          <p className="ops-notice-lead">{channelLead}</p>
        </div>
      </div>

      <form onSubmit={handleSend} className="ops-notice-form">
        {channel === 'both' ? (
          <section className="ops-notice-block">
            <header className="ops-notice-block-head">
              <span className="ops-notice-step">1</span>
              <div>
                <h4>Canal</h4>
                <p>Elegí por dónde sale el aviso.</p>
              </div>
            </header>
            <fieldset className="ops-notice-set">
              <legend className="sr-only">Canal</legend>
              <label className={`ops-notice-chip ops-notice-chip--md${sendDm ? ' is-on' : ''}`}>
                <input type="checkbox" checked={sendDm} onChange={(e) => { setSendDm(e.target.checked); setConfirmMass(false); }} />
                <MessageSquare size={14} aria-hidden /> Mensaje interno
              </label>
              <label className={`ops-notice-chip ops-notice-chip--mail${sendMail ? ' is-on' : ''}`}>
                <input type="checkbox" checked={sendMail} onChange={(e) => { setSendMail(e.target.checked); setConfirmMass(false); }} />
                <Mail size={14} aria-hidden /> Mail
              </label>
            </fieldset>
          </section>
        ) : null}

        <section className="ops-notice-block">
          <header className="ops-notice-block-head">
            <span className="ops-notice-step">{destStep}</span>
            <div>
              <h4>Destino</h4>
              <p>Un socio puntual o todo el padrón.</p>
            </div>
          </header>
          <fieldset className="ops-notice-set ops-notice-set--dest">
            <legend className="sr-only">Destino</legend>
            <button
              type="button"
              className={`ops-notice-dest${audience === 'one' ? ' is-on' : ''}`}
              onClick={() => { setAudience('one'); dropReview(); }}
            >
              <UserRound size={18} aria-hidden />
              <span>
                <strong>Un socio</strong>
                <em>Buscá por nombre, DNI o n°</em>
              </span>
            </button>
            <button
              type="button"
              className={`ops-notice-dest${audience === 'all' ? ' is-on' : ''}`}
              onClick={() => { setAudience('all'); setRecipientId(''); dropReview(); }}
            >
              <Users size={18} aria-hidden />
              <span>
                <strong>Todos los socios</strong>
                <em>{sendMail ? 'Se cuenta al revisar' : 'Bandeja interna'}</em>
              </span>
            </button>
          </fieldset>

          {audience === 'one' ? (
            <div className="ops-notice-pick">
              {recipientId ? (
                <div className="ops-notice-picked">
                  <span>
                    <small>Seleccionado</small>
                    <strong>{selectedLabel}</strong>
                    {sendMail ? (
                      <em>{selectedHasMail ? selectedCard.maskedEmail : 'Sin mail real'}</em>
                    ) : null}
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setRecipientId('');
                      setMemberQuery('');
                      setMemberPick(EMPTY_PICK);
                    }}
                  >
                    <X size={14} /> Cambiar
                  </button>
                </div>
              ) : (
                <>
                  <div className="ops-notice-search">
                    <Search size={15} aria-hidden />
                    <input
                      type="search"
                      className="form-input"
                      value={memberQuery}
                      onChange={(e) => setMemberQuery(e.target.value)}
                      placeholder="Nombre, apellido, DNI, n° de socio, mail o teléfono…"
                      autoComplete="off"
                      aria-label="Buscar socio"
                    />
                  </div>
                  <button
                    type="button"
                    className={`ops-notice-advanced-toggle${showAdvancedPick ? ' is-open' : ''}`}
                    aria-expanded={showAdvancedPick}
                    onClick={() => setShowAdvancedPick((v) => !v)}
                  >
                    Búsqueda avanzada
                    <ChevronDown size={15} aria-hidden />
                  </button>
                  {showAdvancedPick ? (
                    <div className="ops-notice-filters">
                      <label>
                        <span className="form-label">Nombre</span>
                        <input
                          className="form-input"
                          value={memberPick.firstName}
                          onChange={(e) => setMemberPick((prev) => ({ ...prev, firstName: e.target.value }))}
                          autoComplete="off"
                        />
                      </label>
                      <label>
                        <span className="form-label">Apellido</span>
                        <input
                          className="form-input"
                          value={memberPick.lastName}
                          onChange={(e) => setMemberPick((prev) => ({ ...prev, lastName: e.target.value }))}
                          autoComplete="off"
                        />
                      </label>
                      <label>
                        <span className="form-label">DNI</span>
                        <input
                          className="form-input"
                          inputMode="numeric"
                          value={memberPick.dni}
                          onChange={(e) => setMemberPick((prev) => ({ ...prev, dni: e.target.value }))}
                          autoComplete="off"
                        />
                      </label>
                      <label>
                        <span className="form-label">N° de socio</span>
                        <input
                          className="form-input"
                          inputMode="numeric"
                          value={memberPick.memberNumber}
                          onChange={(e) => setMemberPick((prev) => ({ ...prev, memberNumber: e.target.value }))}
                          autoComplete="off"
                        />
                      </label>
                      <label>
                        <span className="form-label">Grupo familiar</span>
                        <input
                          className="form-input"
                          value={memberPick.familyId}
                          onChange={(e) => setMemberPick((prev) => ({ ...prev, familyId: e.target.value }))}
                          autoComplete="off"
                        />
                      </label>
                    </div>
                  ) : null}
                  <div className="ops-notice-hits">
                    {filteredMembers.length === 0 ? (
                      <p>
                        {remoteBusy
                          ? 'Buscando en el padrón…'
                          : (clubMailSearchMissMessage(memberQuery.trim() || memberPick.memberNumber)
                            || 'No se encontraron socios con ese criterio.')}
                      </p>
                    ) : filteredMembers.map((m) => {
                      const card = presentMemberPicker(m);
                      return (
                        <button
                          key={m.memberId}
                          type="button"
                          onClick={() => {
                            setRecipientId(m.memberId);
                            setMemberQuery('');
                            setMemberPick(EMPTY_PICK);
                            dropReview();
                          }}
                        >
                          <strong>{card.name || m.name}</strong>
                          <span>{card.detail}</span>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          ) : (
            <p className="ops-notice-count">
              {sendDm ? 'El mensaje interno lo ven todos en la bandeja. ' : ''}
              {sendMail ? 'El mail se cuenta en el servidor, con el padrón completo, antes de salir.' : ''}
            </p>
          )}
        </section>

        <section className="ops-notice-block">
          <header className="ops-notice-block-head">
            <span className="ops-notice-step">{msgStep}</span>
            <div>
              <h4>Mensaje</h4>
              <p>Escribilo vos o pedile un borrador a la IA.</p>
            </div>
          </header>

          <div className="ops-notice-ai">
            <label className="form-label" htmlFor="ops-notice-ai">Ayuda de IA</label>
            <div className="ops-notice-ai-row">
              <textarea
                id="ops-notice-ai"
                className="form-input"
                rows={2}
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder="Ej.: canchas cerradas el sábado por el zonda."
              />
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={draftWithGemini}
                disabled={Boolean(busy)}
              >
                <Sparkles size={14} />
                {busy === 'ai' ? 'Redactando…' : (subject || content ? 'Mejorar' : 'Redactar')}
              </button>
            </div>
          </div>

          {ok ? (
            <div role="status" className="ops-notice-ok">{ok}</div>
          ) : null}
          {error ? (
            <div role="alert" className="ops-notice-err">{error}</div>
          ) : null}
          {mailRun?.status === 'sending' ? (
            <MailSendMeter run={mailRun} compact />
          ) : null}

          <label className="form-label" htmlFor="ops-notice-subject">Asunto</label>
          <input
            id="ops-notice-subject"
            className="form-input"
            value={subject}
            onChange={(e) => { setSubject(e.target.value); dropReview(); }}
            placeholder="Asunto del comunicado"
            required
          />

          <label className="form-label" htmlFor="ops-notice-body">Cuerpo</label>
          <textarea
            id="ops-notice-body"
            className="form-input"
            rows={8}
            value={content}
            onChange={(e) => { setContent(e.target.value); dropReview(); }}
            placeholder="Texto que recibe el socio"
            required
          />
        </section>

        {sendMail ? (
          <section className="ops-notice-block ops-mail-review">
            <header className="ops-notice-block-head">
              <span className="ops-notice-step">{channel === 'both' ? '4' : '3'}</span>
              <div>
                <h4>Revisar destinatarios</h4>
                <p>El conteo sale del padrón, no de las fichas abiertas en esta pantalla.</p>
              </div>
            </header>
            <label className="alerts-photo-add">
              <ImagePlus size={14} aria-hidden="true" />
              Adjuntar fotos
              <input
                type="file"
                accept="image/*"
                multiple
                disabled={Boolean(busy) || photos.length >= 6}
                onChange={(e) => {
                  const files = Array.from(e.target.files || []);
                  e.target.value = '';
                  dropReview();
                  setPhotos((prev) => {
                    const room = 6 - prev.length;
                    const next = files.slice(0, room).flatMap((file) => {
                      if (file.type && !file.type.startsWith('image/')) return [];
                      if (file.size > 10 * 1024 * 1024) return [];
                      return [{ file, preview: URL.createObjectURL(file), name: file.name, path: '', url: '' }];
                    });
                    if (next.length < files.length) setError('Solo imágenes de hasta 10 MB, como máximo 6.');
                    return [...prev, ...next];
                  });
                }}
              />
            </label>
            {photos.length ? (
              <div className="alerts-photos">
                {photos.map((photo) => (
                  <figure key={photo.preview}>
                    <img src={photo.preview} alt={photo.name || 'Foto del correo'} />
                    <button
                      type="button"
                      aria-label={`Quitar ${photo.name || 'foto'}`}
                      onClick={() => {
                        URL.revokeObjectURL(photo.preview);
                        dropReview();
                        setPhotos((prev) => prev.filter((item) => item.preview !== photo.preview));
                      }}
                    >
                      <X size={12} />
                    </button>
                  </figure>
                ))}
              </div>
            ) : null}
            <p className="ops-notice-lead">Las fotos van dentro del correo.</p>
            <button type="button" className="btn btn-secondary" onClick={reviewAudience} disabled={Boolean(busy)}>
              <Search size={14} />
              {busy === 'review' ? 'Contando el padrón…' : 'Revisar destinatarios'}
            </button>
            {preview?.counts ? (
              <>
                {preview.holdCampaignId ? (
                  <div className="ops-notice-confirm" role="status">
                    <p>
                      Hay un envío en duda ({preview.holdCampaignId}). No sale otro hasta dejar constancia. Eso no reenvía correos.
                    </p>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={acknowledgeHold} disabled={Boolean(busy)}>
                      {busy === 'hold' ? 'Guardando…' : 'Dejar constancia, sin reenviar'}
                    </button>
                  </div>
                ) : null}
                <dl className="ops-mail-ledger">
                  {[
                    ['Socios operativos', preview.counts.operational],
                    ['Con correo real', preview.counts.withRealEmail],
                    ['Direcciones únicas', preview.counts.uniqueAddresses],
                    ['Sin correo', preview.counts.missingEmail],
                    ['Alias excluidos', preview.counts.aliasExcluded],
                    ['Correos compartidos', preview.counts.sharedAddresses],
                    ['Excluidos por baja', preview.counts.excludedByBaja],
                    ['Van a salir', preview.counts.recipients],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
                {preview.counts.sharedGroups?.length ? (
                  <ul className="ops-mail-shared">
                    {preview.counts.sharedGroups.map((group) => (
                      <li key={group.join('-')}>N° {group.join(' y N° ')} comparten un correo. Sale una sola vez.</li>
                    ))}
                  </ul>
                ) : null}
                <div className="ops-notice-search">
                  <Search size={16} aria-hidden />
                  <input
                    className="form-input"
                    value={lookupQuery}
                    onChange={(e) => { setLookupQuery(e.target.value); setLookupNote(''); }}
                    placeholder="Buscar un socio por nombre o número"
                    aria-label="Buscar por qué entra o queda afuera"
                  />
                  <button type="button" className="btn btn-secondary btn-sm" onClick={lookupMember} disabled={Boolean(busy)}>
                    {busy === 'lookup' ? 'Buscando…' : 'Ver motivo'}
                  </button>
                </div>
                {lookupHits.length ? (
                  <ul className="ops-mail-hits">
                    {lookupHits.map((hit) => (
                      <li key={hit.memberNumber}>
                        <strong>{hit.name || `N° ${hit.memberNumber}`}</strong>
                        <span>
                          N° {hit.memberNumber}
                          {hit.maskedEmail ? ` · ${hit.maskedEmail}` : ''}
                          {' · '}
                          {MAIL_REASONS[hit.reason] || hit.reason}
                          {hit.alsoHeldBy?.length ? ` · también N° ${hit.alsoHeldBy.join(', N° ')}` : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {lookupNote ? <p role="status">{lookupNote}</p> : null}
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowLetter((open) => !open)}>
                  {showLetter ? 'Ocultar el correo' : 'Vista previa del correo'}
                </button>
                {showLetter ? (
                  <article className="ops-mail-letter">
                    <p>Sede Rivadavia</p>
                    <h4 className="serif-font">Jockey Club San Juan</h4>
                    <p>De {preview.from}</p>
                    <p>Para {preview.counts.recipients} {preview.counts.recipients === 1 ? 'dirección' : 'direcciones'}</p>
                    <h5>{subject}</h5>
                    <p>{content}</p>
                    {photos.length ? (
                      <div className="alerts-photos">
                        {photos.map((photo) => (
                          <img key={photo.preview} src={photo.url || photo.preview} alt={photo.name || 'Foto del correo'} />
                        ))}
                      </div>
                    ) : null}
                  </article>
                ) : null}
                <label className="ops-mail-confirm">
                  <input
                    type="checkbox"
                    checked={confirmSend}
                    disabled={Boolean(preview.holdCampaignId)}
                    onChange={(e) => setConfirmSend(e.target.checked)}
                  />
                  Confirmo el envío a {preview.counts.recipients} {preview.counts.recipients === 1 ? 'dirección' : 'direcciones'}.
                </label>
              </>
            ) : null}
          </section>
        ) : null}

        {confirmMass ? (
          <div className="ops-notice-confirm" role="status">
            {confirmLine} Confirmá para despacharlo.
          </div>
        ) : null}

        <div className="ops-notice-sendbar">
          <p className="ops-notice-sendbar-hint">
            {audience === 'one' && selectedLabel
              ? `Para ${selectedLabel}`
              : audience === 'all'
                ? 'Envío masivo al padrón'
                : 'Elegí un destino para enviar'}
          </p>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={Boolean(busy) || (sendMail && (!preview?.previewId || !confirmSend || Boolean(preview?.holdCampaignId)))}
          >
            <Send size={16} />
            {busy === 'send'
              ? (mailRun?.total
                ? `Enviando ${((Number(mailRun.sent) || 0) + (Number(mailRun.failed) || 0))} de ${mailRun.total}`
                : 'Enviando…')
              : confirmMass
                ? 'Confirmar envío'
                : (channels ? `Enviar ${channels}` : 'Enviar')}
          </button>
        </div>
      </form>
    </div>
  );
}
