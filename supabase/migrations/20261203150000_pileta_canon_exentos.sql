-- Estas fichas no pagan el derecho a pileta.
-- La cuota social no cambia. El resto del grupo, si no está en la lista, sigue pagando.

update public.members
set meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('poolCanonExempt', true),
    updated_at = now()
where member_number in (
  '10733',
  '3478',
  '4244',
  '4350',
  '100920',
  '100923',
  '100924',
  '100925',
  '100926',
  '11649',
  '12336',
  '12337',
  '12363',
  '12364',
  '9624'
);
