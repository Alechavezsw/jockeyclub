-- El usuario de la sesión se calcula una vez por consulta.
-- No cambia quién puede ver cada fila.
alter policy "alert_ack_own" on public.alert_acknowledgements
  using (((profile_id = (select auth.uid())) OR has_staff_access()))
  with check (((profile_id = (select auth.uid())) OR has_staff_access()));

alter policy "app_settings_select" on public.app_settings
  using (((select auth.uid()) IS NOT NULL));

alter policy "audit_insert_authenticated" on public.audit_logs
  with check (((select auth.uid()) IS NOT NULL));

alter policy "claims_insert" on public.claims
  with check (((select auth.uid()) IS NOT NULL));

alter policy "claims_select" on public.claims
  using ((has_staff_access() OR (member_number IN ( SELECT members.member_number    FROM members   WHERE (members.profile_id = (select auth.uid()))))));

alter policy "colonia_guard_auth_self" on public.colonia_guardian_authorizations
  using ((member_id IN ( SELECT m.id    FROM members m   WHERE ((m.profile_id = (select auth.uid())) OR ((m.meta ->> 'profileId'::text) = ((select auth.uid()))::text)))));

alter policy "concession_spaces_select" on public.concession_spaces
  using (((select auth.uid()) IS NOT NULL));

alter policy "dues_imputations_select" on public.dues_imputations
  using ((( SELECT has_capability('payments.read'::text) AS has_capability) OR (EXISTS ( SELECT 1    FROM members m   WHERE ((m.id = dues_imputations.member_id) AND (m.profile_id = (select auth.uid())))))));

alter policy "employees_select_staff" on public.employees
  using (((profile_id = (select auth.uid())) OR has_capability('hr.read'::text) OR (has_staff_access() AND (NOT is_cashier_desk()))));

alter policy "event_reg_insert_member" on public.event_registrations
  with check ((has_staff_access() OR (EXISTS ( SELECT 1    FROM members m   WHERE ((m.id = event_registrations.member_id) AND (m.profile_id = (select auth.uid())))))));

alter policy "event_reg_select" on public.event_registrations
  using ((has_staff_access() OR (EXISTS ( SELECT 1    FROM members m   WHERE ((m.id = event_registrations.member_id) AND (m.profile_id = (select auth.uid())))))));

alter policy "facilities_select" on public.facilities
  using (((select auth.uid()) IS NOT NULL));

alter policy "guest_passes_select" on public.guest_passes
  using ((has_staff_access() OR (host_member_number IN ( SELECT members.member_number    FROM members   WHERE (members.profile_id = (select auth.uid()))))));

alter policy "guest_passes_write" on public.guest_passes
  using ((has_staff_access() OR (host_member_number IN ( SELECT members.member_number    FROM members   WHERE (members.profile_id = (select auth.uid()))))))
  with check ((has_staff_access() OR (host_member_number IN ( SELECT members.member_number    FROM members   WHERE (members.profile_id = (select auth.uid()))))));

alter policy "adherents_select" on public.member_adherents
  using ((EXISTS ( SELECT 1    FROM members m   WHERE ((m.id = member_adherents.member_id) AND ((m.profile_id = (select auth.uid())) OR has_staff_access())))));

alter policy "member_dues_entries_read" on public.member_dues_entries
  using ((has_staff_access() OR has_accounting_access() OR has_capability('payments.read'::text) OR (EXISTS ( SELECT 1    FROM members m   WHERE ((m.id = member_dues_entries.member_id) AND (m.profile_id = (select auth.uid())))))));

alter policy "frozen_agreements_select" on public.member_dues_frozen_agreements
  using ((( SELECT has_staff_access() AS has_staff_access) OR (member_id IN ( SELECT m.id    FROM members m   WHERE (m.profile_id = ( SELECT auth.uid() AS uid))))));

alter policy "frozen_periods_select" on public.member_dues_frozen_periods
  using ((( SELECT has_staff_access() AS has_staff_access) OR (member_id IN ( SELECT m.id    FROM members m   WHERE (m.profile_id = ( SELECT auth.uid() AS uid))))));

alter policy "member_dues_periods_select" on public.member_dues_periods
  using ((( SELECT has_capability('payments.read'::text) AS has_capability) OR (EXISTS ( SELECT 1    FROM members m   WHERE ((m.id = member_dues_periods.member_id) AND (m.profile_id = (select auth.uid())))))));

alter policy "member_payments_select" on public.member_payments
  using ((( SELECT has_capability('payments.read'::text) AS has_capability) OR (EXISTS ( SELECT 1    FROM members m   WHERE ((m.id = member_payments.member_id) AND (m.profile_id = (select auth.uid())))))));

alter policy "membership_applications_insert" on public.membership_applications
  with check ((has_staff_access() OR (profile_id = (select auth.uid())) OR (profile_id IS NULL)));

alter policy "membership_applications_select" on public.membership_applications
  using ((has_staff_access() OR (profile_id = (select auth.uid()))));

alter policy "messages_insert" on public.messages
  with check (((select auth.uid()) IS NOT NULL));

alter policy "messages_select" on public.messages
  using ((has_staff_access() OR (sender_key = ((select auth.uid()))::text) OR (recipient_key = ((select auth.uid()))::text) OR (recipient_key = 'all'::text) OR (recipient_key IN ( SELECT members.member_number    FROM members   WHERE (members.profile_id = (select auth.uid())))) OR (sender_key IN ( SELECT members.member_number    FROM members   WHERE (members.profile_id = (select auth.uid())))) OR ((recipient_key = 'ops'::text) AND has_staff_access())));

alter policy "messages_update" on public.messages
  using ((has_staff_access() OR (recipient_key = ((select auth.uid()))::text) OR (recipient_key IN ( SELECT members.member_number    FROM members   WHERE (members.profile_id = (select auth.uid()))))))
  with check ((has_staff_access() OR (recipient_key = ((select auth.uid()))::text) OR (recipient_key IN ( SELECT members.member_number    FROM members   WHERE (members.profile_id = (select auth.uid()))))));

alter policy "mp_intents_select" on public.mp_intents
  using ((has_staff_access() OR (EXISTS ( SELECT 1    FROM members m   WHERE ((m.id = mp_intents.member_id) AND (m.profile_id = (select auth.uid())))))));

alter policy "news_rsvp_all" on public.news_rsvps
  using (((select auth.uid()) IS NOT NULL))
  with check (((select auth.uid()) IS NOT NULL));

alter policy "notification_reads_own" on public.notification_reads
  using ((profile_id = (select auth.uid())))
  with check ((profile_id = (select auth.uid())));

alter policy "notifications_own" on public.notifications
  using (((profile_id = (select auth.uid())) OR has_admin_access()))
  with check (((profile_id = (select auth.uid())) OR has_admin_access()));

alter policy "profile_authorizations_select" on public.profile_authorizations
  using (((profile_id = (select auth.uid())) OR has_staff_access()));

alter policy "profile_identifiers_select" on public.profile_identifiers
  using (((profile_id = (select auth.uid())) OR has_staff_access()));

alter policy "profile_roles_select" on public.profile_roles
  using (((profile_id = (select auth.uid())) OR has_staff_access()));

alter policy "profiles_select_own_or_staff" on public.profiles
  using (((id = (select auth.uid())) OR has_staff_access()));

alter policy "profiles_update_own" on public.profiles
  using (((id = (select auth.uid())) OR has_admin_access()));

alter policy "waitlist_select" on public.reservation_waitlist
  using ((has_staff_access() OR (EXISTS ( SELECT 1    FROM members m   WHERE ((m.id = reservation_waitlist.member_id) AND (m.profile_id = (select auth.uid()))))) OR (member_number IN ( SELECT members.member_number    FROM members   WHERE (members.profile_id = (select auth.uid()))))));

alter policy "waitlist_write" on public.reservation_waitlist
  using ((has_staff_access() OR (EXISTS ( SELECT 1    FROM members m   WHERE ((m.id = reservation_waitlist.member_id) AND (m.profile_id = (select auth.uid()))))) OR (member_number IN ( SELECT members.member_number    FROM members   WHERE (members.profile_id = (select auth.uid()))))))
  with check ((has_staff_access() OR (EXISTS ( SELECT 1    FROM members m   WHERE ((m.id = reservation_waitlist.member_id) AND (m.profile_id = (select auth.uid()))))) OR (member_number IN ( SELECT members.member_number    FROM members   WHERE (members.profile_id = (select auth.uid()))))));

alter policy "reservations_insert" on public.reservations
  with check ((has_staff_access() OR (EXISTS ( SELECT 1    FROM members m   WHERE ((m.id = reservations.member_id) AND (m.profile_id = (select auth.uid()))))) OR (member_number IN ( SELECT members.member_number    FROM members   WHERE (members.profile_id = (select auth.uid()))))));

alter policy "reservations_select" on public.reservations
  using ((has_staff_access() OR (EXISTS ( SELECT 1    FROM members m   WHERE ((m.id = reservations.member_id) AND (m.profile_id = (select auth.uid()))))) OR (member_number IN ( SELECT members.member_number    FROM members   WHERE (members.profile_id = (select auth.uid()))))));

alter policy "survey_resp_insert" on public.survey_responses
  with check (((select auth.uid()) IS NOT NULL));

alter policy "survey_resp_select" on public.survey_responses
  using ((has_staff_access() OR (member_number IN ( SELECT members.member_number    FROM members   WHERE (members.profile_id = (select auth.uid()))))));

alter policy "surveys_select" on public.surveys
  using (((select auth.uid()) IS NOT NULL));
