/**
 * Semantic layer: the single place where business metrics are defined.
 * The AI never writes these formulas itself — it selects metrics/dimensions
 * and the compiler turns them into SQL. Each metric belongs to exactly one
 * model, so multi-metric questions are aggregated per model and joined at the
 * same grain (no fan-out double counting).
 */
import { membershipScopeSql, membershipScopeLabel, leadChannelSql, leadStatusSql, leadRules } from '../warehouse/rules.js';

export type Format = 'currency' | 'number' | 'percent' | 'decimal' | 'days';

export interface SemanticModel {
  id: string;
  table: string;
  label: string;
  timeColumn: string;
  timeLabel: string;
  defaultWhere?: string;      // always applied (documented in provenance)
  defaultRuleLabel?: string;  // human description of defaultWhere for notes
  dims: Record<string, string>; // dimension id -> SQL expression
  source: string;
  drill: { columns: [string, string, string][]; order: string }; // [sql, key, label] for item-level records
}

export interface Metric {
  id: string;
  label: string;
  model: string;
  sql: string;               // aggregate SQL expression over the model table
  format: Format;
  description: string;
  higherIsBetter?: boolean;
  caveat?: string;
  additive?: boolean;        // can be summed across rows of a breakdown
}

export const DIMENSIONS: Record<string, { label: string; description: string }> = {
  first_format: { label: 'First format', description: 'Format of the client\'s first attended class' },
  main_format: { label: 'Main format', description: 'Format with 60%+ of the client\'s classes, else Mixed' },
  second_format: { label: 'Second format tried', description: 'First different format the client attended' },
  format_mix: { label: 'Format mix', description: 'Single format, two formats or all three' },
  credited_format: { label: 'Credited format', description: 'Format a membership is credited to (most used in its last 60 days)' },
  client_type: { label: 'Client type', description: 'New client vs existing' },
  frequency_band: { label: 'Frequency band', description: 'Classes per active month' },
  location: { label: 'Location', description: 'Canonical studio / partner / pop-up location' },
  city: { label: 'City', description: 'Mumbai or Bengaluru (from location, else Momence host)' },
  category: { label: 'Category', description: 'Main Category from the sales sheet (Memberships, Class Packages, Single Classes, Intro Offers, Private Training, Retail, Studio Hire, Credits & Other); for visits, the category of the product used' },
  product_group: { label: 'Product group', description: 'Product Group from the sales sheet, one level below category (Monthly, Annual, Class Package, Walk-In Class, Food & Drink, …)' },
  product: { label: 'Product', description: 'Cleaned product / membership name' },
  sold_by: { label: 'Sold by', description: 'Associate who made the sale ("Online / self-serve" when blank)' },
  payment_method: { label: 'Payment method', description: 'How the client paid' },
  discount_code: { label: 'Discount code', description: 'Discount / promo code applied' },
  teacher: { label: 'Teacher', description: 'Instructor' },
  class_name: { label: 'Class', description: 'Cleaned class format name' },
  class_type: { label: 'Class type', description: 'Session type (Barre 57, PowerCycle, Strength …)' },
  day_of_week: { label: 'Day of week', description: 'Day of the week' },
  time_slot: { label: 'Time slot', description: 'Morning (<12:00), Afternoon (<17:00), Evening' },
  start_time: { label: 'Start time', description: 'Class start time (HH:MM)' },
  source: { label: 'Lead source', description: 'Lead / client acquisition source' },
  channel: { label: 'Channel', description: 'Acquisition channel — lead sources grouped by the governed mapping in config/business-rules.json (leads.channels)' },
  associate: { label: 'Associate', description: 'Sales associate owning the lead' },
  stage: { label: 'Lead stage', description: 'CRM pipeline stage' },
  status: { label: 'Status', description: 'Record status (lead status / membership status)' },
  membership: { label: 'Membership', description: 'Membership / package name' },
  campaign: { label: 'Campaign', description: 'Ad campaign name' },
  discounted: { label: 'Discounted or full price', description: 'Whether the sale item was discounted' },
  usage_band: { label: 'Usage band', description: 'Classes used on the membership' },
  last_visit_gap: { label: 'Last visit before end', description: 'Days between the last visit and the membership end date' },
  term_length: { label: 'Term length', description: 'Length of the membership' },
  ad_network: { label: 'Ad network', description: 'Meta or Google Ads' },
  spend_attribution: { label: 'Spend attribution', description: 'Direct (studio campaign) or shared (city-wide campaign, split by lead share)' },
  adset: { label: 'Ad set / ad group', description: 'Meta ad set or Google ad group' },
  ad: { label: 'Ad', description: 'Individual ad' },
  platform: { label: 'Platform', description: 'Ad platform (Facebook, Instagram …)' },
  trial_product: { label: 'Trial product', description: 'Product used for the first visit' },
  visit_type: { label: 'Visit type', description: 'Momence first-visit label (New - Trial Class, New - Paid First Visit, …)' },
  client: { label: 'Client ID', description: 'Momence member ID' },
  weekpart: { label: 'Weekday / weekend', description: 'Weekday or weekend' },
  hour: { label: 'Hour', description: 'Hour of day (HH:00)' },
  prime_time: { label: 'Prime time', description: 'Prime (06–10, 18–21) vs off-peak' },
  slot: { label: 'Slot', description: 'Day + start time (e.g. Mon 07:15)' },
  recurring_class: { label: 'Recurring class', description: 'Class + day + time at a studio' },
  class_teacher: { label: 'Class × teacher', description: 'Class format paired with teacher' },
  studio_class: { label: 'Studio × class', description: 'Location paired with class format' },
  room_size: { label: 'Room size', description: 'Capacity band: Small ≤8, Medium 9–12, Large 13+' },
  product_family: { label: 'Product family', description: 'Unlimited / time-based, Class packs, Single class, Newcomer offers, Privates, Retail, Other' },
  seller_type: { label: 'Sold by staff or online', description: 'Staff-assisted vs online / self-serve sale' },
  customer_type: { label: 'New vs repeat', description: "New = the member's first purchase of all time; Repeat = any later purchase" },
  notice: { label: 'Notice given', description: 'Hours between cancellation and class (late-cancel notice band)' },
  first_visit_type: { label: 'First visit type', description: 'Momence label of the visit (trial, paid first visit, repeat…)' },
  new_client_type: { label: 'New client type', description: 'The New sheet\'s “Is New” label — New - Trial Class / Hosted Class / Referral Class / Paid First Visit / Others / Influencer Sign Up / Complimentary. Conversion differs hugely by type.' },
  format: { label: 'Format', description: 'Barre / powerCycle / Strength Lab (Other = hosted / unknown), derived from the class name' },
  crm_channel: { label: 'Channel (as in CRM sheet)', description: 'Channel exactly as entered in the leads sheet, before the governed source → channel grouping' },
  status_group: { label: 'Outcome', description: 'Converted / not converted (new clients) or lead status' },
};

const WEEKPART = (ts: string) => `case when dayofweek(${ts}) in (0, 6) then 'Weekend' else 'Weekday' end`;
const HOUR = (ts: string) => `lpad(cast(hour(${ts}) as varchar), 2, '0') || ':00'`;
const PRIME = (ts: string) => `case when (hour(${ts}) >= 6 and hour(${ts}) < 10) or (hour(${ts}) >= 18 and hour(${ts}) < 21) then 'Prime time' else 'Off-peak' end`;
/** Barre vs powerCycle vs Strength Lab, from a class-name column. */
export const FORMAT = (c: string) => `case when ${c} is null or trim(${c}) = '' then null when lower(${c}) similar to '.*(power ?cycle|cycle).*' then 'powerCycle' when lower(${c}) like '%strength%' then 'Strength Lab' when lower(${c}) similar to '.*(hosted|unknown|nutrition|event|workshop).*' then 'Other' else 'Barre' end`;
const SLOT = (ts: string) => `strftime(${ts}, '%a %H:%M')`;
/** Rolls the sheet's Main Category / Product Group up to the families used in reports. */
const PRODUCT_FAMILY = `case when category = 'Intro Offers' then 'Newcomer offers' when category = 'Private Training' then 'Privates' when category = 'Retail' then 'Retail'
  when product_group in ('Money Credit', 'Gift Card') then 'Credits & gift cards' when category = 'Memberships' then 'Unlimited / time-based'
  when category = 'Class Packages' then 'Class packs' when category = 'Single Classes' then 'Single class' else 'Other' end`;

export const MODELS: SemanticModel[] = [
  {
    id: 'sales', table: 'fct_sales', label: 'Sales', timeColumn: 'payment_ts', timeLabel: 'payment date',
    source: 'Sales Analytics › Sales',
    dims: {
      location: 'location', city: 'city', category: 'category', product_group: 'product_group', product: 'product', sold_by: 'sold_by',
      payment_method: 'payment_method', discount_code: 'discount_code', membership: 'product',
      day_of_week: 'dayname(payment_ts)', client: 'member_id', weekpart: WEEKPART('payment_ts'), hour: HOUR('payment_ts'),
      product_family: PRODUCT_FAMILY, seller_type: `case when is_self_serve then 'Online / self-serve' else 'Staff' end`,
      discounted: `case when coalesce(discount_amount, 0) > 0 then 'Discounted' else 'Full price' end`,
      customer_type: `case when is_first_purchase then 'New' else 'Repeat' end`,
    },
    drill: { order: 'payment_ts desc', columns: [
      ['payment_ts::varchar', 'payment_ts', 'Paid at'], ['customer_name', 'customer_name', 'Client'], ['member_id', 'member_id', 'Member ID'],
      ['product', 'product', 'Product'], ['category', 'category', 'Category'], ['gross_amount', 'gross_amount', 'Amount (gross)'],
      ['tax_amount', 'tax_amount', 'GST'], ['discount_amount', 'discount_amount', 'Discount'], ['discount_code', 'discount_code', 'Code'],
      ['payment_method', 'payment_method', 'Method'], ['sold_by', 'sold_by', 'Sold by'], ['location', 'location', 'Location'], ['sale_id', 'sale_id', 'Sale ID'],
    ] },
  },
  {
    id: 'visits', table: 'fct_visits', label: 'Bookings & visits', timeColumn: 'session_ts', timeLabel: 'class date',
    source: 'Day End Report - Part 4 › Checkins (2024+) and Bookings Data (history)',
    defaultWhere: "not is_imported and session_ts <= (now() at time zone 'Asia/Kolkata')",
    dims: {
      location: 'location', city: 'city', teacher: 'teacher', class_name: 'class_name', product: 'product',
      category: 'category', day_of_week: 'day_of_week', time_slot: 'time_slot', visit_type: 'new_label', client: 'member_id',
      membership: 'product', weekpart: WEEKPART('session_ts'), hour: HOUR('session_ts'), prime_time: PRIME('session_ts'), slot: SLOT('session_ts'),
      recurring_class: `coalesce(location,'') || ' · ' || coalesce(class_name,'') || ' · ' || strftime(session_ts, '%a %H:%M')`,
      class_teacher: `coalesce(class_name,'') || ' · ' || coalesce(teacher,'')`, studio_class: `coalesce(location,'') || ' · ' || coalesce(class_name,'')`,
      first_visit_type: 'new_label', format: FORMAT('class_name'),
    },
    drill: { order: 'session_ts desc', columns: [
      ['session_ts::varchar', 'session_ts', 'Class time'], ['member_id', 'member_id', 'Member ID'], ['class_name', 'class_name', 'Class'],
      ['teacher', 'teacher', 'Teacher'], ['location', 'location', 'Location'], ['product', 'product', 'Paid with'], ['category', 'category', 'Category'],
      ['attended', 'attended', 'Attended'], ['late_cancelled', 'late_cancelled', 'Late cancel'], ['complimentary', 'complimentary', 'Complimentary'],
      ['paid_amount', 'paid_amount', 'Visit value'], ['new_label', 'new_label', 'Visit type'], ['source', 'source', 'Source'],
    ] },
  },
  {
    id: 'sessions', table: 'fct_sessions', label: 'Classes', timeColumn: 'session_ts', timeLabel: 'class date',
    source: 'Day End Report - Part 3 › Sessions', defaultWhere: 'is_past',
    dims: {
      location: 'location', city: 'city', teacher: 'teacher', class_type: 'class_type', class_name: 'session_name',
      day_of_week: 'day_of_week', time_slot: 'time_slot', start_time: 'start_time', weekpart: WEEKPART('session_ts'), hour: HOUR('session_ts'),
      prime_time: PRIME('session_ts'), slot: SLOT('session_ts'),
      recurring_class: `coalesce(location,'') || ' · ' || coalesce(session_name,'') || ' · ' || strftime(session_ts, '%a %H:%M')`,
      class_teacher: `coalesce(session_name,'') || ' · ' || coalesce(teacher,'')`, studio_class: `coalesce(location,'') || ' · ' || coalesce(session_name,'')`,
      format: FORMAT('session_name'),
      room_size: `case when capacity <= 8 then 'Small (≤8)' when capacity <= 12 then 'Medium (9–12)' else 'Large (13+)' end`,
    },
    drill: { order: 'session_ts desc', columns: [
      ['session_ts::varchar', 'session_ts', 'Class time'], ['session_name', 'session_name', 'Class'], ['session_title', 'session_title', 'Session name'], ['class_type', 'class_type', 'Type'],
      ['teacher', 'teacher', 'Teacher'], ['location', 'location', 'Location'], ['capacity', 'capacity', 'Capacity'], ['booked', 'booked', 'Booked'],
      ['checked_in', 'checked_in', 'Checked in'], ['late_cancelled', 'late_cancelled', 'Late cancels'], ['round(checked_in / nullif(capacity, 0), 4)', 'fill', 'Fill'],
      ['revenue', 'revenue', 'Revenue'], ['complimentary', 'complimentary', 'Comp'], ['session_id', 'session_id', 'Session ID'],
    ] },
  },
  {
    id: 'new_clients', table: 'fct_new_clients', label: 'New clients', timeColumn: 'first_visit_ts', timeLabel: 'first visit date',
    source: 'Day End Report - Part 1 › New', defaultWhere: 'is_new_client',
    dims: {
      location: 'first_visit_location', city: 'city', trial_product: 'trial_product', teacher: 'first_visit_teacher',
      source: 'source', channel: 'lead_channel', associate: 'lead_associate', client: 'member_id',
      weekpart: WEEKPART('first_visit_ts'), hour: HOUR('first_visit_ts'), prime_time: PRIME('first_visit_ts'), day_of_week: 'dayname(first_visit_ts)',
      status_group: `case when is_converted then 'Converted' else 'Not converted' end`, first_visit_type: 'first_visit_type', new_client_type: 'is_new_label',
      format: FORMAT('first_visit_class'), class_name: 'first_visit_class',
    },
    drill: { order: 'first_visit_ts desc', columns: [
      ['first_visit_ts::varchar', 'first_visit_ts', 'First visit'], ['client_name', 'client_name', 'Client'], ['member_id', 'member_id', 'Member ID'],
      ['first_visit_location', 'first_visit_location', 'Location'], ['trial_product', 'trial_product', 'Trial product'], ['first_visit_teacher', 'first_visit_teacher', 'Teacher'],
      ['is_converted', 'is_converted', 'Converted'], ['conversion_ts::varchar', 'conversion_ts', 'Converted on'], ['retention_status', 'retention_status', 'Retention'], ['conversion_product', 'conversion_product', 'First qualifying purchase'],
      ['conversion_value', 'conversion_value', 'Purchase value'], ['days_to_convert', 'days_to_convert', 'Days to convert'], ['visits_post_trial', 'visits_post_trial', 'Visits after trial'],
      ['ltv', 'ltv', 'LTV'], ['source', 'source', 'Source'],
    ] },
  },
  {
    id: 'trials', table: 'fct_new_clients', label: 'Trials (all first-visit attendees)', timeColumn: 'first_visit_ts', timeLabel: 'first visit date',
    source: 'Day End Report - Part 1 › New', defaultWhere: 'is_trial',
    dims: {
      location: 'first_visit_location', city: 'city', trial_product: 'trial_product', teacher: 'first_visit_teacher',
      source: 'source', channel: 'lead_channel', associate: 'lead_associate', client: 'member_id',
      weekpart: WEEKPART('first_visit_ts'), hour: HOUR('first_visit_ts'), prime_time: PRIME('first_visit_ts'), day_of_week: 'dayname(first_visit_ts)',
      status_group: `case when is_converted then 'Converted' else 'Not converted' end`, first_visit_type: 'first_visit_type',
      format: FORMAT('first_visit_class'), class_name: 'first_visit_class',
    },
    drill: { order: 'first_visit_ts desc', columns: [
      ['first_visit_ts::varchar', 'first_visit_ts', 'First visit'], ['client_name', 'client_name', 'Client'], ['member_id', 'member_id', 'Member ID'],
      ['first_visit_location', 'first_visit_location', 'Location'], ['trial_product', 'trial_product', 'Trial product'], ['first_visit_teacher', 'first_visit_teacher', 'Teacher'],
      ['is_converted', 'is_converted', 'Converted'], ['conversion_ts::varchar', 'conversion_ts', 'Converted on'], ['retention_status', 'retention_status', 'Retention'], ['conversion_product', 'conversion_product', 'First qualifying purchase'],
      ['conversion_value', 'conversion_value', 'Purchase value'], ['days_to_convert', 'days_to_convert', 'Days to convert'], ['visits_post_trial', 'visits_post_trial', 'Visits after trial'],
      ['ltv', 'ltv', 'LTV'], ['source', 'source', 'Source'],
    ] },
  },
  {
    id: 'leads', table: 'fct_leads', label: 'Leads', timeColumn: 'created_ts', timeLabel: 'lead created date',
    source: '❖ PM - Leads ❖ › ◉ Leads',
    dims: {
      location: 'location', city: 'city', source: 'source', channel: leadChannelSql('source'), crm_channel: 'channel', associate: 'associate', stage: 'stage',
      status: 'status', class_type: 'class_type', campaign: 'utm_campaign', weekpart: WEEKPART('created_ts'), day_of_week: 'dayname(created_ts)',
      status_group: `case when is_converted then 'Converted' when is_trial_completed then 'Trial completed' else 'No trial' end`,
    },
    drill: { order: 'created_ts desc', columns: [
      ['created_date::varchar', 'created_date', 'Created'], ['lead_name', 'lead_name', 'Lead'], ['phone', 'phone', 'Phone'], ['source', 'source', 'Source'],
      [leadChannelSql('source'), 'channel', 'Channel'], ['stage', 'stage', 'Stage'], ['status', 'status', 'Status'], ['associate', 'associate', 'Associate'],
      ['location', 'location', 'Centre'], ['trial_status', 'trial_status', 'Trial'], ['is_converted', 'is_converted', 'Converted'], ['conversion_status', 'conversion_status', 'CRM conversion status'],
      ['ltv', 'ltv', 'LTV'], ['visits', 'visits', 'Visits'], ['member_id', 'member_id', 'Member ID'],
    ] },
  },
  {
    id: 'ads', table: 'fct_ad_spend', label: 'Paid ads', timeColumn: 'ad_date', timeLabel: 'ad delivery date',
    source: 'pm_index › Ad Daily, Campaign Daily, Leads',
    dims: { city: 'city', location: 'location', campaign: 'campaign', platform: 'platform', ad_network: 'ad_network', adset: 'adset', ad: 'ad', spend_attribution: "case when allocated then 'Shared (city-wide, split by lead share)' else 'Direct (studio campaign)' end", weekpart: WEEKPART('ad_date'), day_of_week: 'dayname(ad_date)' },
    drill: { order: 'ad_date desc', columns: [
      ['ad_date::varchar', 'ad_date', 'Date'], ['ad_network', 'ad_network', 'Network'], ['case when allocated then round(alloc_share * 100, 1)::varchar || \'% share\' else \'direct\' end', 'attribution', 'Attribution'], ['campaign', 'campaign', 'Campaign'], ['platform', 'platform', 'Platform'], ['city', 'city', 'City'],
      ['spend', 'spend', 'Spend'], ['impressions', 'impressions', 'Impressions'], ['clicks', 'clicks', 'Clicks'], ['ad_leads', 'ad_leads', 'Platform leads'], ['signups', 'signups', 'Sign-ups'],
      ['round(spend / nullif(ad_leads, 0), 2)', 'cpl', 'CPL'],
    ] },
  },
  {
    id: 'memberships', table: 'fct_memberships', label: 'Membership expiries', timeColumn: 'end_ts', timeLabel: 'membership end date',
    source: 'Lapsed New › Lapsed',
    // recurring memberships only — rules editable in config/business-rules.json (renewal.exclude_*)
    get defaultWhere() { return membershipScopeSql('membership', 'amount_paid'); },
    get defaultRuleLabel() { return membershipScopeLabel(); },
    dims: {
      location: 'location', city: 'city', membership: 'membership', status: 'status', sold_by: 'sold_by',
      usage_band: `case when coalesce(total_sessions, 0) = 0 then '0 classes used' when total_sessions < 4 then '1–3 classes' when total_sessions < 8 then '4–7 classes' when total_sessions < 12 then '8–11 classes' else '12+ classes' end`,
      last_visit_gap: `case when last_visit_ts is null then 'Never visited' when date_diff('day', last_visit_ts, end_ts) <= 7 then 'Visited in last week' when date_diff('day', last_visit_ts, end_ts) <= 21 then '8–21 days before end' when date_diff('day', last_visit_ts, end_ts) <= 45 then '22–45 days before end' else 'Gone quiet 45+ days' end`,
      term_length: `case when date_diff('day', start_ts, end_ts) <= 35 then '≤ 1 month' when date_diff('day', start_ts, end_ts) <= 100 then '2–3 months' when date_diff('day', start_ts, end_ts) <= 200 then '4–6 months' else '6+ months' end`,
      product_family: `case when lower(coalesce(membership,'')) similar to '.*(newcomer|intro|2 for 1|trial).*' then 'Newcomer offers' when lower(coalesce(membership,'')) similar to '.*(unlimited|annual|month|week).*' then 'Unlimited / time-based' when lower(coalesce(membership,'')) similar to '.*(package|pack|[0-9]+ class).*' then 'Class packs' when lower(coalesce(membership,'')) similar to '.*(single|class).*' then 'Single / complimentary class' else 'Other' end`,
    },
    drill: { order: 'end_ts desc', columns: [
      ['client_name', 'client_name', 'Client'], ['member_id', 'member_id', 'Member ID'], ['membership', 'membership', 'Membership'], ['status', 'status', 'Status'],
      ['start_date::varchar', 'start_date', 'Start'], ['end_date::varchar', 'end_date', 'End'], ['amount_paid', 'amount_paid', 'Paid'], ['location', 'location', 'Location'],
      ['total_sessions', 'total_sessions', 'Sessions used'], ['remaining_sessions', 'remaining_sessions', 'Remaining'], ['last_visit_ts::varchar', 'last_visit_ts', 'Last visit'], ['sold_by', 'sold_by', 'Sold by'],
    ] },
  },
  {
    id: 'late_cancels', table: 'fct_late_cancellations', label: 'Late cancellations', timeColumn: 'session_ts', timeLabel: 'class date',
    source: 'Day End Report - Part 1 › Late Cancellations',
    dims: {
      location: 'home_location', city: 'city', class_name: 'class_name', membership: 'membership', day_of_week: 'dayname(session_ts)', format: FORMAT('class_name'),
      hour: HOUR('session_ts'), weekpart: WEEKPART('session_ts'),
      notice: `case when hours_before_class < 1 then '< 1 hour' when hours_before_class < 3 then '1–3 hours' when hours_before_class < 6 then '3–6 hours' when hours_before_class < 12 then '6–12 hours' else '12+ hours' end`,
    },
    drill: { order: 'session_ts desc', columns: [
      ['session_ts::varchar', 'session_ts', 'Class time'], ['cancelled_ts::varchar', 'cancelled_ts', 'Cancelled at'], ['round(hours_before_class, 1)', 'hours_before_class', 'Hours notice'],
      ['member_id', 'member_id', 'Member ID'], ['class_name', 'class_name', 'Class'], ['membership', 'membership', 'Membership'], ['home_location', 'home_location', 'Home location'],
      ['penalty_amount', 'penalty_amount', 'Penalty'],
    ] },
  },
  {
    id: 'teacher_month', table: 'fct_teacher_month', label: 'Teacher payroll', timeColumn: 'month', timeLabel: 'payroll month',
    source: 'Day End Report - Part 1 › Payroll',
    dims: { teacher: 'teacher', location: 'location', city: 'city' },
    drill: { order: 'month desc', columns: [
      ['month::varchar', 'month', 'Month'], ['teacher', 'teacher', 'Teacher'], ['location', 'location', 'Location'], ['sessions', 'sessions', 'Sessions'],
      ['empty_sessions', 'empty_sessions', 'Empty'], ['customers', 'customers', 'Customers'], ['paid_amount', 'paid_amount', 'Paid'],
      ['new_clients', 'new_clients', 'New clients'], ['converted', 'converted', 'Converted'], ['retained', 'retained', 'Retained'],
    ] },
  },
  {
    id: 'client_formats', table: 'fct_client_format', label: 'Client format profile', timeColumn: 'first_visit_ts', timeLabel: 'first class date',
    source: 'Derived: Checkins + Bookings + Sales + New clients',
    dims: {
      location: 'home_location', city: 'city', format: 'main_format', main_format: 'main_format', first_format: 'first_format',
      second_format: "coalesce(second_format, 'None yet')", format_mix: 'format_mix',
      client_type: "case when is_new_client then 'New client (in period)' else 'Existing client' end",
      frequency_band: "case when visits_per_active_month < 2 then '< 2 / month' when visits_per_active_month < 4 then '2–4 / month' when visits_per_active_month < 8 then '4–8 / month' else '8+ / month' end",
    },
    drill: { order: 'first_visit_ts desc', columns: [
      ['member_id', 'member_id', 'Member ID'], ['home_location', 'home_location', 'Home studio'], ['first_format', 'first_format', 'First format'],
      ['main_format', 'main_format', 'Main format'], ['format_mix', 'format_mix', 'Mix'], ['visits', 'visits', 'Visits'],
      ['barre_visits', 'barre_visits', 'Barre'], ['cycle_visits', 'cycle_visits', 'powerCycle'], ['strength_visits', 'strength_visits', 'Strength Lab'],
      ['round(visits_per_active_month, 1)', 'visits_per_active_month', 'Visits / active month'], ['lifetime_revenue', 'lifetime_revenue', 'Lifetime revenue'],
      ['first_visit_ts::varchar', 'first_visit_ts', 'First class'], ['last_visit_ts::varchar', 'last_visit_ts', 'Last class'],
    ] },
  },
  {
    id: 'membership_formats', table: 'fct_membership_format', label: 'Memberships by credited format', timeColumn: 'end_ts', timeLabel: 'membership end date',
    source: 'Derived: Lapsed New › Lapsed + Checkins',
    get defaultWhere() { return membershipScopeSql('membership', 'amount_paid'); },
    get defaultRuleLabel() { return membershipScopeLabel(); },
    dims: {
      location: 'location', city: 'city', format: 'credited_format', credited_format: 'credited_format', membership: 'membership', status: 'status',
      format_mix: "case when term_formats >= 2 then 'Multi-format' when term_formats = 1 then 'Single format' else 'No classes' end",
    },
    drill: { order: 'end_ts desc', columns: [
      ['client_name', 'client_name', 'Client'], ['member_id', 'member_id', 'Member ID'], ['membership', 'membership', 'Membership'], ['status', 'status', 'Status'],
      ['credited_format', 'credited_format', 'Credited format'], ['term_visits', 'term_visits', 'Visits in term'], ['term_barre', 'term_barre', 'Barre'],
      ['term_cycle', 'term_cycle', 'powerCycle'], ['term_strength', 'term_strength', 'Strength Lab'], ['end_date::varchar', 'end_date', 'End'], ['amount_paid', 'amount_paid', 'Paid'],
    ] },
  },
];

const m = (x: Metric) => x;

const AD_COVERAGE = 'Ad data comes from pm_index, which starts on 1 September 2026; earlier months have no ad data. Check Data health for platform-months with missing spend.';

export const METRICS: Metric[] = [
  // ── Sales ────────────────────────────────────────────────────────────────
  m({ id: 'revenue', label: 'Revenue (gross)', model: 'sales', sql: 'sum(gross_amount)', format: 'currency', additive: true, higherIsBetter: true,
    description: 'Cash collected on successful sale items, including GST: Payment Value (Incl VAT) less money credits redeemed and refunds. Credits count once, when they are bought.' }),
  m({ id: 'net_revenue', label: 'Revenue (net of GST)', model: 'sales', sql: 'sum(net_amount)', format: 'currency', additive: true, higherIsBetter: true,
    description: 'Gross revenue minus the GST on it.' }),
  m({ id: 'gst', label: 'GST collected', model: 'sales', sql: 'sum(tax_amount)', format: 'currency', additive: true,
    description: 'GST on the cash collected.' }),
  m({ id: 'transactions', label: 'Transactions', model: 'sales', sql: 'count(distinct coalesce(sale_id, sale_item_id))', format: 'number', higherIsBetter: true,
    description: 'Distinct sales (a sale can contain several items; items without a sale id count as their own sale).' }),
  m({ id: 'units_sold', label: 'Units sold', model: 'sales', sql: 'sum(quantity)', format: 'number', additive: true, higherIsBetter: true,
    description: 'Sale items sold (the sales sheet has one row per item and no quantity).' }),
  m({ id: 'paying_clients', label: 'Paying clients', model: 'sales', sql: 'count(distinct member_id)', format: 'number', higherIsBetter: true,
    description: 'Distinct clients with at least one valid purchase.' }),
  m({ id: 'atv', label: 'Avg transaction value', model: 'sales', sql: 'sum(gross_amount) / nullif(count(distinct coalesce(sale_id, sale_item_id)), 0)', format: 'currency', higherIsBetter: true,
    description: 'Gross revenue ÷ transactions.' }),
  m({ id: 'revenue_per_client', label: 'Revenue per paying client', model: 'sales', sql: 'sum(gross_amount) / nullif(count(distinct member_id), 0)', format: 'currency', higherIsBetter: true,
    description: 'Gross revenue ÷ distinct paying clients.' }),
  m({ id: 'discount_amount', label: 'Discount value', model: 'sales', sql: 'sum(discount_amount)', format: 'currency', additive: true, higherIsBetter: false,
    description: 'Discounts given on valid sale items, incl. GST so they compare with gross revenue (the sheet states them excl. GST).' }),
  m({ id: 'discount_rate', label: 'Discount %', model: 'sales', sql: 'sum(discount_amount) / nullif(sum(gross_amount) + sum(discount_amount), 0)', format: 'percent', higherIsBetter: false,
    description: 'Discounts ÷ (gross revenue + discounts), i.e. share of list value given away.' }),
  m({ id: 'list_value', label: 'List value (before discount)', model: 'sales', sql: 'sum(gross_amount) + sum(coalesce(discount_amount, 0))', format: 'currency', additive: true, higherIsBetter: true,
    description: 'Gross revenue plus discounts — what the items would have sold for at list price.' }),
  m({ id: 'discounted_transactions', label: 'Discounted transactions', model: 'sales', sql: 'count(distinct coalesce(sale_id, sale_item_id)) filter (where coalesce(discount_amount, 0) > 0)', format: 'number', higherIsBetter: false,
    description: 'Transactions with at least one discounted item.' }),
  m({ id: 'discounted_txn_share', label: 'Discounted transactions %', model: 'sales', sql: 'count(distinct coalesce(sale_id, sale_item_id)) filter (where coalesce(discount_amount, 0) > 0) / nullif(count(distinct coalesce(sale_id, sale_item_id)), 0)', format: 'percent', higherIsBetter: false,
    description: 'Share of transactions that carried a discount.' }),
  m({ id: 'avg_discount', label: 'Avg discount per discounted sale', model: 'sales', sql: 'sum(discount_amount) / nullif(count(distinct coalesce(sale_id, sale_item_id)) filter (where coalesce(discount_amount, 0) > 0), 0)', format: 'currency', higherIsBetter: false,
    description: 'Discount value ÷ discounted transactions.' }),
  m({ id: 'units_per_transaction', label: 'Units per transaction', model: 'sales', sql: 'sum(quantity) / nullif(count(distinct coalesce(sale_id, sale_item_id)), 0)', format: 'decimal', higherIsBetter: true,
    description: 'Units sold ÷ transactions.' }),
  m({ id: 'avg_unit_price', label: 'Avg selling price per unit', model: 'sales', sql: 'sum(gross_amount) / nullif(sum(quantity), 0)', format: 'currency', higherIsBetter: true,
    description: 'Gross revenue ÷ units sold.' }),
  m({ id: 'membership_revenue', label: 'Membership revenue', model: 'sales', sql: "sum(gross_amount) filter (where category = 'Memberships')", format: 'currency', additive: true, higherIsBetter: true,
    description: 'Gross revenue from the Memberships category.' }),
  m({ id: 'package_revenue', label: 'Class package revenue', model: 'sales', sql: "sum(gross_amount) filter (where category = 'Class Packages')", format: 'currency', additive: true, higherIsBetter: true,
    description: 'Gross revenue from the Class Packages category.' }),

  // ── Visits ───────────────────────────────────────────────────────────────
  m({ id: 'visits', label: 'Visits (attended)', model: 'visits', sql: 'count(*) filter (where attended)', format: 'number', additive: true, higherIsBetter: true,
    description: 'Bookings where the client checked in, from the booking records (Checkins sheet). Can differ by a few from Class check-ins, which sums the class rosters (late edits, hosted / unbooked attendees).' }),
  m({ id: 'bookings', label: 'Bookings', model: 'visits', sql: 'count(*) filter (where not early_cancelled)', format: 'number', additive: true, higherIsBetter: true,
    description: 'Bookings excluding early (free) cancellations.' }),
  m({ id: 'late_cancellations', label: 'Late cancellations', model: 'visits', sql: 'count(*) filter (where late_cancelled)', format: 'number', additive: true, higherIsBetter: false,
    description: 'Bookings late-cancelled.' }),
  m({ id: 'late_cancel_rate', label: 'Late-cancel rate', model: 'visits', sql: 'count(*) filter (where late_cancelled) / nullif(count(*) filter (where not early_cancelled), 0)', format: 'percent', higherIsBetter: false,
    description: 'Late cancellations ÷ bookings.' }),
  m({ id: 'visiting_clients', label: 'Visiting clients (total)', model: 'visits', sql: 'count(distinct member_id) filter (where attended)', format: 'number', higherIsBetter: true,
    description: 'Distinct clients with at least one attended visit (paying + complimentary).' }),
  m({ id: 'paying_visiting_clients', label: 'Visiting clients (paying)', model: 'visits', sql: 'count(distinct member_id) filter (where attended and not complimentary and coalesce(paid_amount, 0) > 0)', format: 'number', higherIsBetter: true,
    description: 'Distinct clients with an attended visit paid through a membership, package or single class (excludes complimentary).',
    caveat: 'Uses per-visit paid value; only reliable from Checkins coverage (2024+).' }),
  m({ id: 'visits_per_client', label: 'Visits per client', model: 'visits', sql: 'count(*) filter (where attended) / nullif(count(distinct member_id) filter (where attended), 0)', format: 'decimal', higherIsBetter: true,
    description: 'Attended visits ÷ visiting clients.' }),
  m({ id: 'trial_visits', label: 'Trial visits', model: 'visits', sql: "count(*) filter (where attended and new_label ilike 'new - trial%')", format: 'number', additive: true, higherIsBetter: true,
    description: 'Attended visits labelled "New - Trial Class" by Momence.' }),
  m({ id: 'new_client_visits', label: 'First visits (new clients)', model: 'visits', sql: "count(*) filter (where attended and new_label ilike 'new -%')", format: 'number', additive: true, higherIsBetter: true,
    description: 'Attended visits Momence labels as a client\'s first visit (trial, paid first visit, referral, hosted, influencer, other).' }),
  m({ id: 'complimentary_visits', label: 'Complimentary visits', model: 'visits', sql: 'count(*) filter (where attended and complimentary)', format: 'number', additive: true,
    description: 'Attended visits on complimentary/promotional credits.' }),
  m({ id: 'recognised_visit_value', label: 'Recognised class value', model: 'visits', sql: 'sum(paid_amount) filter (where attended)', format: 'currency', additive: true, higherIsBetter: true,
    description: 'Sum of per-visit value of credits/memberships consumed by attended visits (usage-based, not cash).',
    caveat: 'Not the same as sales revenue: this spreads membership/package value across visits. Available from 2024.' }),

  // ── Classes ──────────────────────────────────────────────────────────────
  m({ id: 'classes', label: 'Classes held', model: 'sessions', sql: 'count(*)', format: 'number', additive: true,
    description: 'Delivered (past) scheduled classes.' }),
  m({ id: 'class_checkins', label: 'Class check-ins', model: 'sessions', sql: 'sum(checked_in)', format: 'number', additive: true, higherIsBetter: true,
    description: 'Check-ins summed across class rosters (Sessions sheet), all formats. Can differ by a few from Visits (attended), which counts booking records.' }),
  m({ id: 'capacity', label: 'Capacity (spots)', model: 'sessions', sql: 'sum(capacity)', format: 'number', additive: true,
    description: 'Total available spots across classes.' }),
  m({ id: 'fill_rate', label: 'Fill rate', model: 'sessions', sql: 'sum(checked_in) / nullif(sum(capacity), 0)', format: 'percent', higherIsBetter: true,
    description: 'Check-ins ÷ capacity.' }),
  m({ id: 'class_average', label: 'Class average (excl. empty)', model: 'sessions', sql: 'sum(checked_in) / nullif(count(*) filter (where checked_in > 0), 0)', format: 'decimal', higherIsBetter: true,
    description: 'Check-ins ÷ classes with at least one check-in.' }),
  m({ id: 'class_average_all', label: 'Class average (incl. empty)', model: 'sessions', sql: 'sum(checked_in) / nullif(count(*), 0)', format: 'decimal', higherIsBetter: true,
    description: 'Check-ins ÷ all classes held.' }),
  m({ id: 'empty_classes', label: 'Empty classes', model: 'sessions', sql: 'count(*) filter (where checked_in = 0)', format: 'number', additive: true, higherIsBetter: false,
    description: 'Classes with zero check-ins.' }),
  m({ id: 'class_revenue', label: 'Class revenue', model: 'sessions', sql: 'sum(revenue)', format: 'currency', additive: true, higherIsBetter: true,
    description: 'Session-level revenue attributed by Momence (per-visit value).',
    caveat: 'Usage-based value attributed to classes; do not add to sales revenue.' }),
  m({ id: 'revenue_per_class', label: 'Class revenue per class', model: 'sessions', sql: 'sum(revenue) / nullif(count(*), 0)', format: 'currency', higherIsBetter: true,
    description: 'Class revenue (the visit value attributed to each class from the pack or membership used) ÷ classes held. Not total sales ÷ classes: retail, unused pack value and non-class sales are excluded.' }),
  m({ id: 'scheduled_classes', label: 'Scheduled classes (all)', model: 'sessions', sql: 'count(*)', format: 'number', additive: true,
    description: 'All classes incl. future schedule. Use with include_future=true.' }),

  // ── New clients & conversion ─────────────────────────────────────────────
  m({ id: 'trials', label: 'Trials', model: 'trials', sql: 'count(*)', format: 'number', additive: true, higherIsBetter: true,
    description: 'Every member in the New sheet who attended a session (all first-visit attendees, incl. staff/family and repeat visits).' }),
  m({ id: 'trial_to_new_share', label: 'New-client share of trials', model: 'trials', sql: 'count(*) filter (where is_new_client) / nullif(count(*), 0)', format: 'percent', higherIsBetter: true,
    description: 'New clients (Is New contains "new") ÷ trials.' }),
  m({ id: 'new_clients', label: 'New clients', model: 'new_clients', sql: 'count(*)', format: 'number', additive: true, higherIsBetter: true,
    description: 'Members in the New sheet whose "Is New" value contains "new" (e.g. New - Trial Class, New - Hosted Class), by first-visit date.' }),
  m({ id: 'converted_clients', label: 'Converted clients', model: 'new_clients', sql: 'count(*) filter (where is_converted)', format: 'number', additive: true, higherIsBetter: true,
    description: 'New clients who made a qualifying purchase at any time after their first visit: a paid membership, class pack, single class or session. Intro offers, retail, credits and free items do not count.' }),
  m({ id: 'conversion_rate', label: 'New client conversion', model: 'new_clients', sql: 'count(*) filter (where is_converted) / nullif(count(*), 0)', format: 'percent', higherIsBetter: true,
    description: 'New clients who made a qualifying purchase (paid membership, class pack, single class or session) at any time after their first visit ÷ all new clients, by first-visit month. No day limit. Lead conversion uses the same purchase rule by lead date.',
    caveat: 'There is no day limit, so recent months keep rising: a lower rate for the latest months is partly because clients have had less time to buy.' }),
  m({ id: 'retained_clients', label: 'Retained clients', model: 'new_clients', sql: 'count(*) filter (where is_retained)', format: 'number', additive: true, higherIsBetter: true,
    description: 'New clients with Retention Status = Retained.' }),
  m({ id: 'converted_retained_clients', label: 'Converted and retained', model: 'new_clients', sql: 'count(*) filter (where is_converted and is_retained)', format: 'number', additive: true, higherIsBetter: true,
    description: 'New clients who converted and whose Retention Status = Retained.' }),
  m({ id: 'retention_rate', label: 'New-client retention', model: 'new_clients', sql: 'count(*) filter (where is_retained) / nullif(count(*), 0)', format: 'percent', higherIsBetter: true,
    description: 'Retained ÷ new clients, by first-visit cohort.', caveat: 'Recent cohorts are still maturing.' }),
  m({ id: 'new_client_avg_ltv', label: 'Avg LTV of new clients', model: 'new_clients', sql: 'avg(coalesce(ltv, 0))', format: 'currency', higherIsBetter: true,
    description: 'Average lifetime value recorded for clients in the cohort.' }),
  m({ id: 'avg_days_to_convert', label: 'Avg days to convert', model: 'new_clients', sql: 'avg(days_to_convert) filter (where is_converted and days_to_convert >= 0)', format: 'days', higherIsBetter: false,
    description: 'Mean days from first visit to the first qualifying purchase, converted clients only.' }),

  // ── Leads ────────────────────────────────────────────────────────────────
  m({ id: 'leads', label: 'Leads', model: 'leads', sql: 'count(*)', format: 'number', additive: true, higherIsBetter: true,
    description: 'Leads created in the period.' }),
  m({ id: 'lead_trials', label: 'Lead trials completed', model: 'leads', sql: 'count(*) filter (where is_trial_completed)', format: 'number', additive: true, higherIsBetter: true,
    description: 'Leads whose trial status indicates a completed trial.' }),
  m({ id: 'lead_to_trial_rate', label: 'Lead→trial rate', model: 'leads', sql: 'count(*) filter (where is_trial_completed) / nullif(count(*), 0)', format: 'percent', higherIsBetter: true,
    description: 'Trials completed ÷ leads (by lead created date).' }),
  m({ id: 'lead_conversions', label: 'Lead conversions', model: 'leads', sql: 'count(*) filter (where is_converted)', format: 'number', additive: true, higherIsBetter: true,
    description: 'Leads whose linked member made a qualifying purchase (paid membership, class pack, single class or session) on or after the lead was created.' }),
  m({ id: 'crm_lead_conversions', label: 'Leads marked converted in the CRM', model: 'leads', sql: 'count(*) filter (where crm_converted)', format: 'number', additive: true,
    description: 'Leads whose CRM conversion status says Converted. Audit figure only; reports use Lead conversions, which are based on sales.' }),
  m({ id: 'lead_conversion_rate', label: 'Lead→member conversion', model: 'leads', sql: 'count(*) filter (where is_converted) / nullif(count(*), 0)', format: 'percent', higherIsBetter: true,
    description: 'Leads with a qualifying purchase on or after lead creation ÷ leads, by lead created date.', caveat: 'There is no day limit, so recent months keep rising.' }),
  m({ id: 'trial_to_member_rate', label: 'Lead trial→member rate', model: 'leads', sql: 'count(*) filter (where is_converted and is_trial_completed) / nullif(count(*) filter (where is_trial_completed), 0)', format: 'percent', higherIsBetter: true,
    description: 'Converted ÷ leads who completed a trial.' }),
  m({ id: 'lead_ltv', label: 'Lead LTV (total)', model: 'leads', sql: 'sum(coalesce(ltv, 0))', format: 'currency', additive: true, higherIsBetter: true,
    description: 'Lifetime value recorded against leads.' }),
  m({ id: 'lead_ltv_per_conversion', label: 'LTV per converted lead', model: 'leads', sql: 'sum(coalesce(ltv, 0)) filter (where is_converted) / nullif(count(*) filter (where is_converted), 0)', format: 'currency', higherIsBetter: true,
    description: 'Lifetime value recorded against converted leads ÷ converted leads.' }),
  m({ id: 'qualified_leads', label: 'Qualified leads', model: 'leads', sql: `count(*) filter (where ${leadStatusSql('qualified')})`, format: 'number', additive: true, higherIsBetter: true,
    description: leadRules().qualified_definition }),
  m({ id: 'qualification_rate', label: 'Qualification rate', model: 'leads', sql: `count(*) filter (where ${leadStatusSql('qualified')}) / nullif(count(*), 0)`, format: 'percent', higherIsBetter: true,
    description: 'Qualified leads ÷ leads.' }),
  m({ id: 'disqualified_leads', label: 'Disqualified leads', model: 'leads', sql: `count(*) filter (where ${leadStatusSql('disqualified')})`, format: 'number', additive: true, higherIsBetter: false,
    description: leadRules().disqualified_definition }),
  m({ id: 'disqualification_rate', label: 'Disqualification rate', model: 'leads', sql: `count(*) filter (where ${leadStatusSql('disqualified')}) / nullif(count(*), 0)`, format: 'percent', higherIsBetter: false,
    description: 'Disqualified leads ÷ leads.' }),
  m({ id: 'lost_only_leads', label: 'Lost leads', model: 'leads', sql: `count(*) filter (where ${leadStatusSql('lost')})`, format: 'number', additive: true, higherIsBetter: false,
    description: leadRules().lost_definition }),
  m({ id: 'unresponsive_leads', label: 'Unresponsive leads', model: 'leads', sql: `count(*) filter (where ${leadStatusSql('unresponsive')})`, format: 'number', additive: true, higherIsBetter: false,
    description: leadRules().unresponsive_definition }),

  // ── Ads ──────────────────────────────────────────────────────────────────
  m({ id: 'ad_spend', label: 'Paid ad spend', model: 'ads', sql: 'sum(spend)', format: 'currency', additive: true,
    description: 'Paid ads spend across Meta and Google Ads (split with meta_spend / google_ads_spend or by ad network).', caveat: AD_COVERAGE }),
  m({ id: 'meta_spend', label: 'Meta ad spend', model: 'ads', sql: "sum(spend) filter (where ad_network = 'Meta')", format: 'currency', additive: true,
    description: 'Meta (Facebook / Instagram) Ads spend.' }),
  m({ id: 'google_ads_spend', label: 'Google Ads spend', model: 'ads', sql: "sum(spend) filter (where ad_network = 'Google Ads')", format: 'currency', additive: true,
    description: 'Google Ads spend.' }),
  m({ id: 'ad_leads', label: 'Ad platform leads', model: 'ads', sql: 'sum(ad_leads)', format: 'number', additive: true, higherIsBetter: true,
    description: 'Leads reported by the ad platforms (Meta + Google).' }),
  m({ id: 'cost_per_lead', label: 'Cost per lead (paid ads)', model: 'ads', sql: 'sum(spend) / nullif(sum(ad_leads), 0)', format: 'currency', higherIsBetter: false,
    description: 'Paid ad spend ÷ platform-reported leads.' }),
  m({ id: 'meta_cost_per_lead', label: 'Cost per lead (Meta)', model: 'ads', sql: "sum(spend) filter (where ad_network = 'Meta') / nullif(sum(ad_leads) filter (where ad_network = 'Meta'), 0)", format: 'currency', higherIsBetter: false,
    description: 'Meta spend ÷ Meta-reported leads.' }),
  m({ id: 'impressions', label: 'Impressions', model: 'ads', sql: 'sum(impressions)', format: 'number', additive: true,
    description: 'Ad impressions.' }),
  m({ id: 'ctr', label: 'Click-through rate', model: 'ads', sql: 'sum(clicks) / nullif(sum(impressions), 0)', format: 'percent', higherIsBetter: true,
    description: 'Clicks ÷ impressions.' }),
  m({ id: 'ad_signups', label: 'Ad sign-ups', model: 'ads', sql: 'sum(signups)', format: 'number', additive: true, higherIsBetter: true,
    description: 'Landing-page form submissions matched to Meta or Google Ads, by the studio chosen on the form.', caveat: AD_COVERAGE }),
  m({ id: 'ad_new_people', label: 'New people from ads', model: 'ads', sql: 'sum(new_people)', format: 'number', additive: true, higherIsBetter: true,
    description: 'Ad sign-ups that are the person\'s first ever submission.', caveat: AD_COVERAGE }),
  m({ id: 'cost_per_signup', label: 'Cost per ad sign-up', model: 'ads', sql: 'sum(spend) / nullif(sum(signups) filter (where has_spend_data), 0)', format: 'currency', higherIsBetter: false,
    description: 'Paid ad spend ÷ matched ad sign-ups. Sign-ups from a platform and month with no spend data are left out.', caveat: AD_COVERAGE }),

  // ── Memberships ──────────────────────────────────────────────────────────
  m({ id: 'memberships_expiring', label: 'Memberships ending', model: 'memberships', sql: 'count(*)', format: 'number', additive: true,
    description: 'Membership instances whose end date falls in the period, whatever their status. Renewal and churn rates count only those whose 60-day renewal window has closed.' }),
  m({ id: 'memberships_other_status', label: 'Ending memberships, other status', model: 'memberships', sql: "count(*) filter (where status is null or status not in ('Renewed', 'Lapsed', 'Grace Period'))", format: 'number', additive: true,
    description: 'Memberships ending in the period that are neither Renewed, Lapsed nor in the Grace Period (e.g. still active, frozen, new, not activated). Memberships ending = Renewed + Lapsed + Grace Period + other status.' }),
  m({ id: 'grace_memberships', label: 'Memberships in grace period', model: 'memberships', sql: "count(*) filter (where status = 'Grace Period')", format: 'number', additive: true,
    description: 'Memberships that ended up to 60 days ago and have not been renewed yet. They can still renew, so they are not lapsed and are left out of churn and renewal rates.' }),
  m({ id: 'grace_members', label: 'Members in grace period', model: 'memberships', sql: "count(distinct member_id) filter (where status = 'Grace Period')", format: 'number',
    description: 'Distinct members holding a membership in the renewal grace period (ended up to 60 days ago, not renewed).' }),
  m({ id: 'grace_value', label: 'Grace-period membership value', model: 'memberships', sql: "sum(coalesce(amount_paid, 0)) filter (where status = 'Grace Period')", format: 'currency', additive: true,
    description: 'Amount originally paid for memberships currently in the renewal grace period — the value still recoverable before it lapses.' }),
  m({ id: 'members_expiring', label: 'Members with an expiry', model: 'memberships', sql: 'count(distinct member_id)', format: 'number',
    description: 'Distinct members with a membership ending in the period.' }),
  m({ id: 'expiring_value', label: 'Value of ending memberships', model: 'memberships', sql: 'sum(coalesce(amount_paid, 0))', format: 'currency', additive: true,
    description: 'Amount originally paid for memberships ending in the period (renewal revenue at stake).' }),

  m({ id: 'memberships_renewed_flag', label: 'Memberships renewed', model: 'memberships', sql: "count(*) filter (where status = 'Renewed')", format: 'number', additive: true, higherIsBetter: true,
    description: 'Memberships ending in the period whose member made a qualifying purchase (paid membership, class pack, single class or session) no later than 60 days after the end date.' }),
  m({ id: 'sheet_renewal_rate', label: 'Renewal rate', model: 'memberships', sql: "count(*) filter (where status = 'Renewed' and window_closed) / nullif(count(*) filter (where status in ('Renewed', 'Lapsed') and window_closed), 0)", format: 'percent', higherIsBetter: true,
    description: 'Renewed ÷ (renewed + lapsed), by membership end date. Renewed = a qualifying purchase no later than 60 days after the end date. Only memberships whose 60 days have passed are counted, so the rate is final.',
    caveat: 'Empty for memberships that ended in the last 60 days. Use Renewed so far for those.' }),
  m({ id: 'renewed_so_far_rate', label: 'Renewed so far', model: 'memberships', sql: "count(*) filter (where status = 'Renewed' and days_since_end >= 0) / nullif(count(*) filter (where status in ('Renewed', 'Lapsed', 'Grace Period') and days_since_end >= 0), 0)", format: 'percent', higherIsBetter: true,
    description: 'Memberships already renewed ÷ memberships ended, including those that can still renew.', caveat: 'Provisional: it rises until 60 days after the end date, then equals the renewal rate. Do not compare it with earlier, closed months.' }),

  // ── Late cancellations (penalties) ───────────────────────────────────────
  m({ id: 'late_cancel_events', label: 'Late cancellations (log)', model: 'late_cancels', sql: 'count(*)', format: 'number', additive: true, higherIsBetter: false,
    description: 'Late-cancellation events from the dedicated log (by class date).' }),
  m({ id: 'late_cancel_penalties', label: 'Late-cancel penalties', model: 'late_cancels', sql: 'sum(penalty_amount)', format: 'currency', additive: true,
    description: 'Penalty amount charged for late cancellations.' }),

  // ── Teachers ─────────────────────────────────────────────────────────────
  m({ id: 'teacher_sessions', label: 'Teacher sessions', model: 'teacher_month', sql: 'sum(sessions)', format: 'number', additive: true,
    description: 'Sessions taught (payroll).' }),
  m({ id: 'teacher_customers', label: 'Teacher customers', model: 'teacher_month', sql: 'sum(customers)', format: 'number', additive: true, higherIsBetter: true,
    description: 'Customers taught (payroll, sum of class attendance).' }),
  m({ id: 'teacher_avg_class', label: 'Teacher class average', model: 'teacher_month', sql: 'sum(customers) / nullif(sum(non_empty_sessions), 0)', format: 'decimal', higherIsBetter: true,
    description: 'Customers ÷ non-empty sessions (payroll basis).' }),
  m({ id: 'teacher_new_clients', label: 'New clients taught', model: 'teacher_month', sql: 'sum(new_clients)', format: 'number', additive: true,
    description: 'New clients whose first visit was with this teacher, by first-visit month (New sheet).' }),
  m({ id: 'teacher_conversion_rate', label: 'Teacher conversion rate', model: 'teacher_month', sql: 'sum(converted) / nullif(sum(new_clients), 0)', format: 'percent', higherIsBetter: true,
    description: 'New clients taught who made a qualifying purchase after the first visit ÷ new clients taught.' }),
  m({ id: 'teacher_retention_rate', label: 'Teacher retention rate', model: 'teacher_month', sql: 'sum(retained) / nullif(sum(new_clients), 0)', format: 'percent', higherIsBetter: true,
    description: 'Retained ÷ new clients taught.' }),

  // ── Additional metrics (governed definitions aligned with Atlas / Studio reference apps) ──
  m({ id: 'membership_rev_share', label: 'Membership revenue share', model: 'sales', sql: "sum(gross_amount) filter (where category = 'Memberships') / nullif(sum(gross_amount), 0)", format: 'percent', higherIsBetter: true,
    description: 'Membership revenue ÷ total revenue.' }),
  m({ id: 'purchase_frequency', label: 'Purchases per client', model: 'sales', sql: 'count(distinct coalesce(sale_id, sale_item_id)) / nullif(count(distinct member_id), 0)', format: 'decimal', higherIsBetter: true,
    description: 'Transactions ÷ paying clients.' }),
  m({ id: 'product_breadth', label: 'Distinct products sold', model: 'sales', sql: 'count(distinct product)', format: 'number',
    description: 'Number of different products sold.' }),
  m({ id: 'new_revenue', label: 'New revenue', model: 'sales', sql: 'sum(gross_amount) filter (where is_first_purchase)', format: 'currency', additive: true, higherIsBetter: true,
    description: "Revenue from members' first-ever purchase (all time, not just this period)." }),
  m({ id: 'repeat_revenue', label: 'Repeat revenue', model: 'sales', sql: 'sum(gross_amount) filter (where not is_first_purchase)', format: 'currency', additive: true, higherIsBetter: true,
    description: 'Revenue from any purchase after a member\'s first-ever purchase (incl. sales with no member id).' }),
  m({ id: 'new_revenue_share', label: 'New revenue share', model: 'sales', sql: 'sum(gross_amount) filter (where is_first_purchase) / nullif(sum(gross_amount), 0)', format: 'percent',
    description: 'Share of revenue from first-ever purchases.' }),
  m({ id: 'new_buyers', label: 'New buyers', model: 'sales', sql: 'count(distinct member_id) filter (where is_first_purchase)', format: 'number', higherIsBetter: true,
    description: 'Members who made their first-ever purchase in the period.' }),
  m({ id: 'self_serve_share', label: 'Online / self-serve share', model: 'sales', sql: 'sum(gross_amount) filter (where is_self_serve) / nullif(sum(gross_amount), 0)', format: 'percent',
    description: 'Share of revenue sold online without an associate.' }),
  m({ id: 'unique_bookers', label: 'Unique bookers', model: 'visits', sql: 'count(distinct member_id) filter (where not early_cancelled)', format: 'number', higherIsBetter: true,
    description: 'Distinct clients with at least one booking (excluding early cancellations).' }),
  m({ id: 'show_up_rate', label: 'Show-up rate', model: 'visits', sql: 'count(*) filter (where attended) / nullif(count(*) filter (where not early_cancelled), 0)', format: 'percent', higherIsBetter: true,
    description: 'Attended ÷ bookings.' }),
  m({ id: 'staff_family_visits', label: 'Staff & family visits', model: 'visits', sql: "count(*) filter (where attended and new_label = 'Staff/Family Visit')", format: 'number', additive: true,
    description: 'Attended visits labelled Staff/Family.' }),
  m({ id: 'booked_seats', label: 'Booked seats', model: 'sessions', sql: 'sum(booked)', format: 'number', additive: true, higherIsBetter: true,
    description: 'Seats booked across classes.' }),
  m({ id: 'booking_fill_rate', label: 'Booking fill', model: 'sessions', sql: 'sum(booked) / nullif(sum(capacity), 0)', format: 'percent', higherIsBetter: true,
    description: 'Booked seats ÷ capacity.' }),
  m({ id: 'class_show_up_rate', label: 'Class show-up rate', model: 'sessions', sql: 'sum(checked_in) / nullif(sum(booked), 0)', format: 'percent', higherIsBetter: true,
    description: 'Check-ins ÷ booked seats.' }),
  m({ id: 'empty_class_rate', label: 'Empty-class rate', model: 'sessions', sql: 'count(*) filter (where checked_in = 0) / nullif(count(*), 0)', format: 'percent', higherIsBetter: false,
    description: 'Empty classes ÷ classes held.' }),
  m({ id: 'unsold_seats', label: 'Unsold seats', model: 'sessions', sql: 'sum(greatest(capacity - checked_in, 0))', format: 'number', additive: true, higherIsBetter: false,
    description: 'Capacity not used by a check-in.' }),
  m({ id: 'revenue_per_attendee', label: 'Class revenue per attendee', model: 'sessions', sql: 'sum(revenue) / nullif(sum(checked_in), 0)', format: 'currency', higherIsBetter: true,
    description: 'Class revenue (visit value attributed to classes from the pack or membership used, not total sales) ÷ class check-ins.' }),
  m({ id: 'revenue_per_seat', label: 'Revenue per seat', model: 'sessions', sql: 'sum(revenue) / nullif(sum(capacity), 0)', format: 'currency', higherIsBetter: true,
    description: 'Class revenue ÷ capacity offered.' }),
  m({ id: 'lost_revenue', label: 'Unsold-seat opportunity', model: 'sessions', sql: 'sum(greatest(capacity - checked_in, 0)) * sum(revenue) / nullif(sum(checked_in), 0)', format: 'currency', higherIsBetter: false,
    description: 'Unsold seats in the period × class revenue per attendee in the period — the value of every empty spot at current yield. Period total, not annualised.', caveat: 'An upper bound for the period; assumes every empty seat could be sold at today\'s yield, which is not realistic.' }),
  m({ id: 'non_paid_rate', label: 'Non-paid share', model: 'sessions', sql: 'sum(non_paid) / nullif(sum(checked_in), 0)', format: 'percent', higherIsBetter: false,
    description: 'Non-paid check-ins ÷ check-ins.' }),
  m({ id: 'membership_att_share', label: 'Membership attendance share', model: 'sessions', sql: 'sum(membership_checkins) / nullif(sum(membership_checkins + package_checkins + intro_offer_checkins + single_class_checkins), 0)', format: 'percent',
    description: 'Check-ins on memberships ÷ paid check-ins by credit type.' }),
  m({ id: 'second_visit_rate', label: 'Second-visit rate', model: 'new_clients', sql: 'count(*) filter (where visits_post_trial > 0) / nullif(count(*), 0)', format: 'percent', higherIsBetter: true,
    description: 'New clients who came back at least once after their first visit.' }),
  m({ id: 'zero_return_rate', label: 'Zero-return rate', model: 'new_clients', sql: 'count(*) filter (where coalesce(visits_post_trial, 0) = 0) / nullif(count(*), 0)', format: 'percent', higherIsBetter: false,
    description: 'New clients who never came back after the first visit.' }),
  m({ id: 'median_days_to_convert', label: 'Median days to convert', model: 'new_clients', sql: 'median(days_to_convert) filter (where is_converted and days_to_convert >= 0)', format: 'days', higherIsBetter: false,
    description: 'Median days from first visit to the first qualifying purchase (converted clients).' }),
  m({ id: 'avg_first_purchase', label: 'Avg first purchase', model: 'new_clients', sql: 'avg(conversion_value) filter (where is_converted)', format: 'currency', higherIsBetter: true,
    description: 'Average value of the first qualifying purchase after the first visit.' }),
  m({ id: 'open_leads', label: 'Open pipeline', model: 'leads', sql: "count(*) filter (where not is_converted and not crm_converted and coalesce(status, '') not in ('Lost', 'Disqualified', 'Won'))", format: 'number',
    description: 'Leads not converted and not lost/disqualified. Includes the unresponsive leads (they are a subset of the open pipeline, not a separate group): open = responsive open + unresponsive.' }),
  m({ id: 'lost_leads', label: 'Lost + disqualified leads', model: 'leads', sql: "count(*) filter (where status in ('Lost', 'Disqualified'))", format: 'number', additive: true, higherIsBetter: false,
    description: 'Leads marked Lost or Disqualified.' }),
  m({ id: 'ad_clicks', label: 'Clicks', model: 'ads', sql: 'sum(clicks)', format: 'number', additive: true, higherIsBetter: true, description: 'Ad clicks.' }),
  m({ id: 'cpc', label: 'Cost per click', model: 'ads', sql: 'sum(spend) / nullif(sum(clicks), 0)', format: 'currency', higherIsBetter: false, description: 'Spend ÷ clicks.' }),
  m({ id: 'cpm', label: 'Cost per 1,000 impressions', model: 'ads', sql: 'sum(spend) * 1000 / nullif(sum(impressions), 0)', format: 'currency', higherIsBetter: false, description: 'Spend × 1000 ÷ impressions.' }),
  m({ id: 'churn_rate', label: 'Churn rate', model: 'memberships', sql: "count(*) filter (where status = 'Lapsed' and window_closed) / nullif(count(*) filter (where status in ('Renewed', 'Lapsed') and window_closed), 0)", format: 'percent', higherIsBetter: false,
    description: 'Lapsed ÷ (Renewed + Lapsed) by membership end date — the complement of the renewal rate. Only memberships whose 60-day renewal window has closed are counted.' }),
  m({ id: 'lapsed_memberships', label: 'Lapsed memberships', model: 'memberships', sql: "count(*) filter (where status = 'Lapsed')", format: 'number', additive: true, higherIsBetter: false,
    description: 'Memberships that ended more than 60 days ago without a qualifying purchase. Memberships still inside the 60 days are counted as grace period.' }),
  m({ id: 'lapsed_members', label: 'Lapsed members', model: 'memberships', sql: "count(distinct member_id) filter (where status = 'Lapsed')", format: 'number', higherIsBetter: false,
    description: 'Distinct members with a membership that ended more than 60 days ago without a renewal.' }),
  m({ id: 'lapsed_value', label: 'Lapsed membership value', model: 'memberships', sql: "sum(coalesce(amount_paid, 0)) filter (where status = 'Lapsed')", format: 'currency', additive: true, higherIsBetter: false,
    description: 'Amount originally paid for memberships that ended more than 60 days ago without a renewal.' }),
  m({ id: 'avg_notice_hours', label: 'Avg late-cancel notice', model: 'late_cancels', sql: 'avg(hours_before_class) filter (where hours_before_class >= 0)', format: 'decimal',
    description: 'Average hours between cancellation and class start for late cancels.' }),
  m({ id: 'late_cancel_clients', label: 'Clients late-cancelling', model: 'late_cancels', sql: 'count(distinct member_id)', format: 'number', higherIsBetter: false,
    description: 'Distinct clients with at least one late cancellation.' }),
  m({ id: 'teacher_paid', label: 'Teacher-attributed revenue', model: 'teacher_month', sql: 'sum(paid_amount)', format: 'currency', additive: true, higherIsBetter: true,
    description: 'Revenue attributed to classes taught (payroll basis).' }),
  m({ id: 'teacher_empty_rate', label: 'Teacher empty-class rate', model: 'teacher_month', sql: 'sum(empty_sessions) / nullif(sum(sessions), 0)', format: 'percent', higherIsBetter: false,
    description: 'Empty sessions ÷ sessions taught.' }),
  // ── format comparison helpers ──
  m({ id: 'session_teachers', label: 'Teachers', model: 'sessions', sql: 'count(distinct teacher)', format: 'number',
    description: 'Distinct teachers who taught at least one class.' }),
  m({ id: 'classes_per_teacher', label: 'Classes per teacher', model: 'sessions', sql: 'count(*) / nullif(count(distinct teacher), 0)', format: 'decimal',
    description: 'Classes held ÷ distinct teachers.' }),
  m({ id: 'avg_capacity', label: 'Avg capacity', model: 'sessions', sql: 'avg(capacity)', format: 'decimal',
    description: 'Average seats per class.' }),
  m({ id: 'sold_out_rate', label: 'Sold-out rate', model: 'sessions', sql: 'count(*) filter (where capacity > 0 and booked >= capacity) / nullif(count(*), 0)', format: 'percent', higherIsBetter: true,
    description: 'Share of classes where bookings reached capacity.' }),
  m({ id: 'high_fill_rate', label: 'Classes ≥ 75% full', model: 'sessions', sql: 'count(*) filter (where capacity > 0 and checked_in >= 0.75 * capacity) / nullif(count(*), 0)', format: 'percent', higherIsBetter: true,
    description: 'Share of classes with check-ins at or above 75% of capacity.' }),
  m({ id: 'low_fill_rate', label: 'Classes < 35% full', model: 'sessions', sql: 'count(*) filter (where capacity > 0 and checked_in < 0.35 * capacity) / nullif(count(*), 0)', format: 'percent', higherIsBetter: false,
    description: 'Share of classes with check-ins below 35% of capacity (under-fillers).' }),
  m({ id: 'class_late_cancels', label: 'Late cancellations (class)', model: 'sessions', sql: 'sum(late_cancelled)', format: 'number', additive: true, higherIsBetter: false,
    description: 'Late cancellations recorded against classes held.' }),
  m({ id: 'non_empty_classes', label: 'Non-empty classes', model: 'sessions', sql: 'count(*) filter (where checked_in > 0)', format: 'number', additive: true, higherIsBetter: true,
    description: 'Classes with at least one check-in.' }),
  m({ id: 'class_late_cancel_rate', label: 'Class late-cancel rate', model: 'sessions', sql: 'sum(late_cancelled) / nullif(sum(booked) + sum(late_cancelled), 0)', format: 'percent', higherIsBetter: false,
    description: 'Late cancellations ÷ (booked seats + late cancellations), from the class roster.' }),
  /* ── format economics (client format profile) ── */
  m({ id: 'format_clients', label: 'Clients (format profile)', model: 'client_formats', sql: 'count(*)', format: 'number', additive: true, higherIsBetter: true,
    description: 'Clients whose first attended class falls in the period, by their format profile.' }),
  m({ id: 'format_new_clients', label: 'New clients (format profile)', model: 'client_formats', sql: 'count(*) filter (where is_new_client)', format: 'number', additive: true, higherIsBetter: true,
    description: 'Clients who started in the period and appear in the new-client report.' }),
  m({ id: 'format_conversion_rate', label: 'Conversion (format profile)', model: 'client_formats', sql: 'count(*) filter (where is_converted) / nullif(count(*) filter (where is_new_client), 0)', format: 'percent', higherIsBetter: true,
    description: 'Share of new clients who made a qualifying purchase after their first visit.' }),
  m({ id: 'format_retention_rate', label: 'Retention (format profile)', model: 'client_formats', sql: 'count(*) filter (where is_retained) / nullif(count(*) filter (where is_new_client), 0)', format: 'percent', higherIsBetter: true,
    description: 'Share of new clients marked retained.' }),
  m({ id: 'multi_format_rate', label: 'Multi-format clients %', model: 'client_formats', sql: 'count(*) filter (where formats_used >= 2) / nullif(count(*), 0)', format: 'percent', higherIsBetter: true,
    description: 'Share of clients who have attended two or more of Barre, powerCycle and Strength Lab.' }),
  m({ id: 'avg_days_to_second_format', label: 'Avg days to try a second format', model: 'client_formats', sql: 'avg(days_to_second_format)', format: 'days', higherIsBetter: false,
    description: 'Days from first class to first class in a different format (clients who crossed over).' }),
  m({ id: 'visits_per_active_month', label: 'Visits per active month', model: 'client_formats', sql: 'avg(visits_per_active_month)', format: 'decimal', higherIsBetter: true,
    description: 'Average classes per month in months the client attended at least once.' }),
  m({ id: 'client_lifetime_visits', label: 'Avg lifetime visits', model: 'client_formats', sql: 'avg(visits)', format: 'decimal', higherIsBetter: true,
    description: 'Average attended classes per client to date.' }),
  m({ id: 'client_active_months', label: 'Avg active months', model: 'client_formats', sql: 'avg(active_months)', format: 'decimal', higherIsBetter: true,
    description: 'Average number of months with at least one class — a tenure proxy.' }),
  m({ id: 'client_avg_ltv', label: 'Avg lifetime revenue per client', model: 'client_formats', sql: 'avg(lifetime_revenue)', format: 'currency', higherIsBetter: true,
    description: 'Average total sales to the client (all products, incl. GST), credited in full to their segment.' }),
  m({ id: 'format_lifetime_revenue', label: 'Lifetime revenue (clients)', model: 'client_formats', sql: 'sum(lifetime_revenue)', format: 'currency', additive: true, higherIsBetter: true,
    description: 'Total sales to these clients to date.' }),
  m({ id: 'barre_revenue_share', label: 'Revenue credited to Barre', model: 'client_formats', sql: 'sum(barre_revenue)', format: 'currency', additive: true, higherIsBetter: true,
    description: "Each client's lifetime revenue split by their share of Barre visits.", caveat: 'Visit-share attribution — an estimate, not how the client paid.' }),
  m({ id: 'cycle_revenue_share', label: 'Revenue credited to powerCycle', model: 'client_formats', sql: 'sum(cycle_revenue)', format: 'currency', additive: true, higherIsBetter: true,
    description: "Each client's lifetime revenue split by their share of powerCycle visits.", caveat: 'Visit-share attribution — an estimate, not how the client paid.' }),
  m({ id: 'strength_revenue_share', label: 'Revenue credited to Strength Lab', model: 'client_formats', sql: 'sum(strength_revenue)', format: 'currency', additive: true, higherIsBetter: true,
    description: "Each client's lifetime revenue split by their share of Strength Lab visits.", caveat: 'Visit-share attribution — an estimate, not how the client paid.' }),
  m({ id: 'strength_visit_share', label: 'Strength Lab share of visits', model: 'client_formats', sql: 'sum(strength_visits) / nullif(sum(visits), 0)', format: 'percent', higherIsBetter: true,
    description: 'Strength Lab classes as a share of all format classes these clients attended.' }),
  m({ id: 'credited_memberships_ending', label: 'Memberships ending (credited)', model: 'membership_formats', sql: 'count(*)', format: 'number', additive: true,
    description: 'Recurring memberships ending in the period, each credited to the format used most in its last 60 days.' }),
  m({ id: 'credited_renewals', label: 'Renewals (credited)', model: 'membership_formats', sql: "count(*) filter (where status = 'Renewed')", format: 'number', additive: true, higherIsBetter: true,
    description: 'Renewed memberships, credited to the format the client used most before it ended.', caveat: 'Credit is behavioural — the data does not record why a client renewed.' }),
  m({ id: 'credited_renewal_rate', label: 'Renewal rate (by credited format)', model: 'membership_formats', sql: "count(*) filter (where status = 'Renewed' and window_closed) / nullif(count(*) filter (where status in ('Renewed', 'Lapsed') and window_closed), 0)", format: 'percent', higherIsBetter: true,
    description: 'Renewed ÷ (renewed + lapsed) for memberships whose 60-day window has closed, by the format credited to each membership.' }),
  m({ id: 'credited_renewal_value', label: 'Renewed membership value', model: 'membership_formats', sql: "sum(amount_paid) filter (where status = 'Renewed')", format: 'currency', additive: true, higherIsBetter: true,
    description: 'Amount paid on the memberships that renewed, by credited format.' }),
  m({ id: 'term_visits_per_membership', label: 'Visits per membership term', model: 'membership_formats', sql: 'avg(term_visits)', format: 'decimal', higherIsBetter: true,
    description: 'Average classes attended during each membership term.' }),
];

export const metricById = new Map(METRICS.map((x) => [x.id, x]));
export const modelById = new Map(MODELS.map((x) => [x.id, x]));

/**
 * Measures that keep moving after the period has ended, because the client can still act. Until they settle, a move in
 * the stated direction is partly (or only) time, so it is shown but never judged as good or bad.
 *  • Conversion has no day limit: recent periods start low and rise. After about six months little changes.
 *  • Lapses and renewals settle when the 60-day renewal window has closed.
 */
const SETTLES: { days: number; low: string[]; high?: string[] }[] = [
  { days: 180, low: ['conversion_rate', 'converted_clients', 'converted_retained_clients', 'retained_clients', 'retention_rate', 'new_client_avg_ltv', 'avg_days_to_convert', 'median_days_to_convert', 'format_conversion_rate', 'format_retention_rate', 'teacher_conversion_rate', 'teacher_retention_rate', 'lead_conversions', 'lead_conversion_rate', 'trial_to_member_rate', 'lead_ltv', 'lead_ltv_per_conversion',
    'second_visit_rate', 'client_avg_ltv', 'client_lifetime_visits', 'client_active_months', 'multi_format_rate', 'avg_days_to_second_format'], high: ['zero_return_rate'] },
  { days: 60, low: ['lapsed_memberships', 'lapsed_members', 'lapsed_value', 'memberships_renewed_flag', 'credited_renewals', 'credited_renewal_value'], high: ['grace_memberships', 'grace_members', 'grace_value'] },
];
export interface Settling { side: 'low' | 'high'; from: string }
const istToday = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
/** Which way a metric still drifts, and the earliest period end that has not settled yet. */
export function settling(metric: string, today = istToday()): Settling | undefined {
  for (const s of SETTLES) {
    const side = s.low.includes(metric) ? 'low' as const : s.high?.includes(metric) ? 'high' as const : undefined;
    if (side) return { side, from: new Date(Date.parse(today) - s.days * 864e5).toISOString().slice(0, 10) };
  }
  return undefined;
}
export function unsettled(metric: string, periodEnd: string, today = istToday()): 'low' | 'high' | undefined {
  const s = settling(metric, today);
  return s && periodEnd >= s.from ? s.side : undefined;
}
