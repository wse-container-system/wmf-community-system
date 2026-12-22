"use strict";
const { Pool, types } = require("pg");
// Dates without a zone are UAE wall-clock times, as in the workbook: keep them as text ("2026-11-01T18:30:00")
types.setTypeParser(1114, (s) => s.replace(" ", "T").slice(0, 19));
types.setTypeParser(1082, (s) => s);

const url = process.env.DATABASE_URL || "postgres://postgres@localhost:5432/wmf";
// Neon (and any connection string with sslmode=require) uses verified SSL; Render's external URL needs SSL too.
const needsSsl = process.env.PGSSL === "require" || /neon\.tech|sslmode=require/.test(url);
const ssl = needsSsl ? true : /render\.com/.test(url) ? { rejectUnauthorized: false } : false;
// pg reads sslmode from the URL and would override our setting, so pass the URL without it
const connectionString = url.replace(/([?&])(sslmode|channel_binding)=[^&]*&?/g, "$1").replace(/([?&])(sslmode|channel_binding)=[^&]*&?/g, "$1").replace(/[?&]$/, "");
const pool = new Pool({ connectionString, ssl, max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 15000 });
pool.on("error", (e) => console.error("Database connection dropped (it reconnects on the next request):", e.message));

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('admin','coordinator','viewer','sponsor')),
  password_hash TEXT NOT NULL,
  must_change BOOLEAN NOT NULL DEFAULT TRUE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS members (
  member_id TEXT PRIMARY KEY,
  member_key TEXT,
  full_name TEXT NOT NULL DEFAULT '',
  primary_email TEXT,
  alt_emails TEXT,
  mobile TEXT,
  gender TEXT,
  community TEXT,
  first_seen TIMESTAMP,
  qr_issued TEXT,
  qr_status TEXT,
  qr_value TEXT,
  qr_created TIMESTAMP,
  data_note TEXT,
  sources TEXT,
  emergency_name TEXT,
  emergency_number TEXT,
  updates_consent TEXT,
  waiver_consent TEXT,
  media_consent TEXT,
  merged_into TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS members_email ON members (lower(primary_email));
CREATE INDEX IF NOT EXISTS members_qr ON members (upper(qr_value));

CREATE TABLE IF NOT EXISTS activities (
  activity_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  activity_type TEXT,
  category TEXT,
  kind TEXT NOT NULL DEFAULT 'ride' CHECK (kind IN ('ride','event','registration','other')),
  location TEXT,
  event_date DATE,
  capacity INTEGER,
  registration_open BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'Active',
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS participation (
  id SERIAL PRIMARY KEY,
  record_id TEXT,
  record_date TIMESTAMP NOT NULL,
  record_type TEXT NOT NULL,
  activity_id TEXT,
  activity_name TEXT,
  activity_type TEXT,
  status TEXT,
  counts_as_visit TEXT,
  member_name TEXT,
  member_email TEXT,
  phone TEXT,
  gender TEXT,
  community TEXT,
  member_key TEXT,
  source TEXT,
  form_response_id TEXT,
  notes TEXT,
  member_id TEXT,
  dedupe_key TEXT UNIQUE,
  imported BOOLEAN NOT NULL DEFAULT FALSE,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at TIMESTAMPTZ,
  void_reason TEXT
);
CREATE INDEX IF NOT EXISTS participation_member ON participation (member_id);
CREATE INDEX IF NOT EXISTS participation_date ON participation (record_date);

CREATE TABLE IF NOT EXISTS history_rides (
  id SERIAL PRIMARY KEY, session_key TEXT, ride_date DATE NOT NULL, initiative TEXT, state TEXT,
  expat INTEGER, arab INTEGER, new_riders INTEGER, attendees INTEGER NOT NULL DEFAULT 0, remarks TEXT
);
CREATE TABLE IF NOT EXISTS history_events (
  id SERIAL PRIMARY KEY, event_key TEXT, report_month DATE NOT NULL, name TEXT NOT NULL, category TEXT,
  collaborator TEXT, frequency TEXT, attendance INTEGER NOT NULL DEFAULT 0, comments TEXT
);

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value JSONB NOT NULL);
CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value BIGINT NOT NULL);

CREATE TABLE IF NOT EXISTS audit_log (
  id SERIAL PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor TEXT,
  action TEXT NOT NULL,
  entity TEXT,
  entity_id TEXT,
  before JSONB,
  after JSONB,
  reason TEXT
);
CREATE INDEX IF NOT EXISTS audit_entity ON audit_log (entity, entity_id);

CREATE TABLE IF NOT EXISTS scan_log (
  id SERIAL PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor TEXT, scanned TEXT, activity_id TEXT, session_date DATE, result TEXT, member_id TEXT
);

ALTER TABLE activities ADD COLUMN IF NOT EXISTS core BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE activities ADD COLUMN IF NOT EXISTS sort_order INTEGER;

-- duplicates
CREATE TABLE IF NOT EXISTS merges (
  id SERIAL PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now(), actor TEXT, reason TEXT,
  kept TEXT NOT NULL, merged TEXT NOT NULL, moved_ids INTEGER[] NOT NULL DEFAULT '{}', kept_before JSONB, undone_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS dupe_dismissed (a TEXT NOT NULL, b TEXT NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT now(), actor TEXT, PRIMARY KEY (a, b));

-- paid events
ALTER TABLE activities ADD COLUMN IF NOT EXISTS price_aed NUMERIC(10,2);
ALTER TABLE activities ADD COLUMN IF NOT EXISTS payment_url TEXT;
ALTER TABLE participation ADD COLUMN IF NOT EXISTS payment_status TEXT;
ALTER TABLE participation ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;
ALTER TABLE participation ADD COLUMN IF NOT EXISTS payment_note TEXT;

-- WMF activations (events, campaigns, workshops …) and the partners WMF works with
CREATE TABLE IF NOT EXISTS partners (
  id SERIAL PRIMARY KEY, name TEXT UNIQUE NOT NULL, kind TEXT, aliases TEXT[] NOT NULL DEFAULT '{}', notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS activations (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  month DATE NOT NULL,
  event_date DATE,
  date_note TEXT,
  category TEXT NOT NULL,
  category_raw TEXT,
  lead_owner TEXT,
  frequency TEXT,
  location TEXT,
  participants INTEGER,
  registrants INTEGER,
  impact TEXT,
  link TEXT,
  status TEXT NOT NULL DEFAULT 'Completed',
  activity_id TEXT,
  source TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS activations_month ON activations (month);
CREATE TABLE IF NOT EXISTS activation_partners (
  activation_id INTEGER NOT NULL REFERENCES activations(id) ON DELETE CASCADE,
  partner_id INTEGER NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
  PRIMARY KEY (activation_id, partner_id)
);

-- newsletters and event emails
CREATE TABLE IF NOT EXISTS newsletters (
  id SERIAL PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'monthly', title TEXT NOT NULL, month DATE, activity_id TEXT,
  intro TEXT, sections JSONB NOT NULL DEFAULT '[]', options JSONB NOT NULL DEFAULT '{}',
  created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS calendar_items (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('wmf_ride','wmf_event','generic_event','track_closure')),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  start_time TEXT,
  end_time TEXT,
  location TEXT,
  status TEXT NOT NULL DEFAULT 'Confirmed',
  recur JSONB,
  exceptions JSONB,
  url TEXT,
  ride_slot TEXT,
  activity_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "session" (
  "sid" varchar NOT NULL COLLATE "default" PRIMARY KEY,
  "sess" json NOT NULL,
  "expire" timestamp(6) NOT NULL
);
CREATE INDEX IF NOT EXISTS "IDX_session_expire" ON "session" ("expire");

-- ===== Cycling Development hub =====
-- a sponsor or viewer can be limited to one corporate partner (NULL = everything their role allows)
ALTER TABLE users ADD COLUMN IF NOT EXISTS company TEXT;
-- how a company's staff record attendance: 'personal' = each person shows their own QR code to the ride lead (the company link only hands out codes);
-- 'self' = people check themselves in with the company QR code


-- ----- Corporate cycling programme -----
CREATE TABLE IF NOT EXISTS corp_companies (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  ride_days TEXT NOT NULL DEFAULT 'Thu',
  ride_time TEXT,
  location TEXT,
  contact TEXT,
  checkin_token TEXT UNIQUE NOT NULL,
  color TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE corp_companies ADD COLUMN IF NOT EXISTS checkin_mode TEXT NOT NULL DEFAULT 'personal';
-- who can collect a personal QR code: 'anyone' with a work email, or only people already on the company's list; and which email endings count as work emails
ALTER TABLE corp_companies ADD COLUMN IF NOT EXISTS qr_access TEXT NOT NULL DEFAULT 'anyone';
ALTER TABLE corp_companies ADD COLUMN IF NOT EXISTS email_domain TEXT;
CREATE TABLE IF NOT EXISTS corp_participants (
  id SERIAL PRIMARY KEY,
  pid TEXT UNIQUE NOT NULL,
  company TEXT NOT NULL REFERENCES corp_companies(code),
  full_name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  email TEXT,
  gender TEXT,
  community TEXT,
  bike_size TEXT,
  status TEXT NOT NULL DEFAULT 'Active',
  joined DATE,
  source TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE corp_participants ADD COLUMN IF NOT EXISTS employee_no TEXT;
CREATE INDEX IF NOT EXISTS corp_participants_company ON corp_participants (company, name_key);
ALTER TABLE corp_participants ADD COLUMN IF NOT EXISTS qr_sent_at TIMESTAMPTZ;
ALTER TABLE corp_participants ADD COLUMN IF NOT EXISTS mobile TEXT;
ALTER TABLE corp_participants ADD COLUMN IF NOT EXISTS height_cm INTEGER;
ALTER TABLE corp_participants ADD COLUMN IF NOT EXISTS bike_type TEXT;
-- L'imad registration form: department (Department League), riding level 0–3 (Curious, Try, Ride, Develop), preferred day, kit and emergency contact
ALTER TABLE corp_participants ADD COLUMN IF NOT EXISTS department TEXT;
ALTER TABLE corp_participants ADD COLUMN IF NOT EXISTS cycling_level INTEGER CHECK (cycling_level BETWEEN 0 AND 3);
ALTER TABLE corp_participants ADD COLUMN IF NOT EXISTS preferred_day TEXT;
ALTER TABLE corp_participants ADD COLUMN IF NOT EXISTS has_own_bike BOOLEAN;
ALTER TABLE corp_participants ADD COLUMN IF NOT EXISTS tshirt_size TEXT;
ALTER TABLE corp_participants ADD COLUMN IF NOT EXISTS emergency_contact_name TEXT;
ALTER TABLE corp_participants ADD COLUMN IF NOT EXISTS emergency_contact_phone TEXT;
ALTER TABLE corp_participants ADD COLUMN IF NOT EXISTS registered_at TIMESTAMPTZ;
-- the answer to "What is your current cycling level?" from a company registration form (staff list upload), kept word for word
ALTER TABLE corp_participants ADD COLUMN IF NOT EXISTS cycling_answer TEXT;
-- Department League points that don't come from attendance (Academy complete, brought a first-timer, ambassador activity)
CREATE TABLE IF NOT EXISTS corp_points (
  id SERIAL PRIMARY KEY,
  participant_id INTEGER NOT NULL REFERENCES corp_participants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  points INTEGER NOT NULL,
  awarded_on DATE NOT NULL,
  note TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS corp_points_participant ON corp_points (participant_id);
ALTER TABLE corp_companies ADD COLUMN IF NOT EXISTS signup_token TEXT UNIQUE;
CREATE TABLE IF NOT EXISTS corp_signups (
  id SERIAL PRIMARY KEY,
  company TEXT NOT NULL,
  ride_key TEXT NOT NULL,
  ride_date DATE NOT NULL,
  participant_id INTEGER NOT NULL REFERENCES corp_participants(id) ON DELETE CASCADE,
  rent BOOLEAN NOT NULL DEFAULT FALSE,
  height_cm INTEGER,
  ref TEXT,
  status TEXT NOT NULL DEFAULT 'Coming',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ,
  UNIQUE (ride_key, participant_id)
);
CREATE INDEX IF NOT EXISTS corp_signups_ride ON corp_signups (company, ride_key);
ALTER TABLE corp_signups ADD COLUMN IF NOT EXISTS slot TEXT;
ALTER TABLE corp_signups ADD COLUMN IF NOT EXISTS confirm_sent_at TIMESTAMPTZ;
ALTER TABLE corp_signups ADD COLUMN IF NOT EXISTS cancel_kind TEXT; -- 'late': staff took her off Who's coming after a last-minute cancel
ALTER TABLE corp_signups ADD COLUMN IF NOT EXISTS noshow_reason TEXT; -- why she signed up but didn't attend (noshows.js), chosen by staff
ALTER TABLE corp_signups ADD COLUMN IF NOT EXISTS noshow_note TEXT;
ALTER TABLE corp_signups ADD COLUMN IF NOT EXISTS sign_png TEXT; -- the rider's finger signature on the bike shop's link when she collects her rental bike (PNG data URL)
ALTER TABLE corp_signups ADD COLUMN IF NOT EXISTS signed_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS corp_seasons (
  id SERIAL PRIMARY KEY,
  company TEXT NOT NULL,
  name TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company, name)
);
CREATE TABLE IF NOT EXISTS corp_season_members (
  season_id INTEGER NOT NULL REFERENCES corp_seasons(id) ON DELETE CASCADE,
  participant_id INTEGER NOT NULL REFERENCES corp_participants(id) ON DELETE CASCADE,
  source TEXT,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (season_id, participant_id)
);
CREATE TABLE IF NOT EXISTS corp_ride_rental (
  company TEXT NOT NULL,
  ride_key TEXT NOT NULL,
  ride_date DATE NOT NULL,
  bikes INTEGER NOT NULL DEFAULT 0,
  price NUMERIC,
  closes_at TEXT,
  PRIMARY KEY (company, ride_key)
);
CREATE TABLE IF NOT EXISTS corp_sessions (
  id SERIAL PRIMARY KEY,
  company TEXT NOT NULL REFERENCES corp_companies(code),
  session_date DATE NOT NULL,
  kind TEXT NOT NULL DEFAULT 'Weekly ride',
  title TEXT NOT NULL DEFAULT '',
  location TEXT,
  status TEXT NOT NULL DEFAULT 'Held' CHECK (status IN ('Scheduled','Held','Cancelled')),
  headcount INTEGER,
  headcount_expat INTEGER,
  headcount_emirati INTEGER,
  headcount_new INTEGER,
  remarks TEXT,
  imported BOOLEAN NOT NULL DEFAULT FALSE,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company, session_date, kind, title)
);
CREATE INDEX IF NOT EXISTS corp_sessions_date ON corp_sessions (session_date);
ALTER TABLE corp_sessions ADD COLUMN IF NOT EXISTS start_time TEXT;
-- regular sessions per company: weekday + which week of the month (0 = every week, 1–4, -1 = last) + time
CREATE TABLE IF NOT EXISTS corp_schedules (
  id SERIAL PRIMARY KEY,
  company TEXT NOT NULL REFERENCES corp_companies(code),
  kind TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  week INTEGER NOT NULL DEFAULT 0 CHECK (week BETWEEN -1 AND 4),
  start_time TEXT,
  location TEXT,
  starts DATE,
  ends DATE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE corp_schedules ADD COLUMN IF NOT EXISTS slots TEXT;
ALTER TABLE corp_schedules ADD COLUMN IF NOT EXISTS map_url TEXT;
ALTER TABLE corp_schedules ADD COLUMN IF NOT EXISTS rent_bikes BOOLEAN NOT NULL DEFAULT true;
-- sign-up closes at this time on the ride day (Rona: 2 PM cut-off); '' = open until the ride
ALTER TABLE corp_schedules ADD COLUMN IF NOT EXISTS signup_close TEXT; -- null = company default (NMDC 2 PM, others open)
ALTER TABLE corp_ride_rental ADD COLUMN IF NOT EXISTS rent_on BOOLEAN;
ALTER TABLE corp_participants ADD COLUMN IF NOT EXISTS saddle_cm NUMERIC(4,1);
CREATE TABLE IF NOT EXISTS corp_attendance (
  id SERIAL PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES corp_sessions(id) ON DELETE CASCADE,
  participant_id INTEGER NOT NULL REFERENCES corp_participants(id) ON DELETE CASCADE,
  method TEXT NOT NULL,
  at TIMESTAMP NOT NULL,
  created_by TEXT,
  UNIQUE (session_id, participant_id)
);
CREATE INDEX IF NOT EXISTS corp_attendance_participant ON corp_attendance (participant_id);
ALTER TABLE corp_attendance ADD COLUMN IF NOT EXISTS sign_png TEXT; -- signed on a scanner link right after the scan
ALTER TABLE corp_attendance ADD COLUMN IF NOT EXISTS signed_at TIMESTAMPTZ;

-- ----- Cycling Development department (staff admin) -----
CREATE TABLE IF NOT EXISTS dept_staff (
  id SERIAL PRIMARY KEY,
  full_name TEXT NOT NULL,
  email TEXT UNIQUE,
  employee_no TEXT,
  job_title TEXT,
  team TEXT,
  start_date DATE,
  leave_entitlement NUMERIC(5,1) NOT NULL DEFAULT 22,
  carry_over NUMERIC(5,1) NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS dept_leave (
  id SERIAL PRIMARY KEY,
  staff_id INTEGER NOT NULL REFERENCES dept_staff(id),
  leave_type TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  days NUMERIC(5,1) NOT NULL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Approved','Rejected','Cancelled')),
  requested_by TEXT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by TEXT,
  decided_at TIMESTAMPTZ,
  decision_note TEXT
);
CREATE INDEX IF NOT EXISTS dept_leave_staff ON dept_leave (staff_id, start_date);
CREATE TABLE IF NOT EXISTS dept_attendance (
  id SERIAL PRIMARY KEY,
  staff_id INTEGER NOT NULL REFERENCES dept_staff(id),
  work_date DATE NOT NULL,
  status TEXT NOT NULL,
  check_in TEXT,
  check_out TEXT,
  location TEXT,
  notes TEXT,
  source TEXT,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (staff_id, work_date)
);
-- shareable scanner pages for staff taking attendance (no sign-in; can only record check-ins)
CREATE TABLE IF NOT EXISTS scanner_links (
  id SERIAL PRIMARY KEY,
  token TEXT UNIQUE NOT NULL,
  label TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'both' CHECK (scope IN ('both','wmf','corporate')),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  scans INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_opened TIMESTAMPTZ,
  last_used TIMESTAMPTZ
);
-- team schedule: time blocks per person per day (office, WMF ride, corporate ride, event…)
CREATE TABLE IF NOT EXISTS dept_shifts (
  id SERIAL PRIMARY KEY,
  staff_id INTEGER NOT NULL REFERENCES dept_staff(id),
  work_date DATE NOT NULL,
  start_time TEXT,
  end_time TEXT,
  activity TEXT NOT NULL,
  note TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dept_shifts_day ON dept_shifts (work_date, staff_id);
-- read-only links to the department (e.g. for a manager)
CREATE TABLE IF NOT EXISTS dept_share_links (
  id SERIAL PRIMARY KEY, token TEXT UNIQUE NOT NULL, label TEXT NOT NULL, active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_opened TIMESTAMPTZ
);
-- a personal link belongs to one person, who can change only their own schedule and leave
ALTER TABLE dept_share_links ADD COLUMN IF NOT EXISTS staff_id INTEGER REFERENCES dept_staff(id);
CREATE TABLE IF NOT EXISTS dept_holidays (holiday DATE PRIMARY KEY, name TEXT NOT NULL);
-- the team calendar's own entries (WMF and corporate rides are shown from their own tables); category is free text
CREATE TABLE IF NOT EXISTS dept_calendar (
  id SERIAL PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'Other',
  start_date DATE NOT NULL, end_date DATE, start_time TEXT, end_time TEXT,
  repeat TEXT CHECK (repeat IN ('weekly','monthly')), until DATE,
  location TEXT, notes TEXT, created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dept_calendar_day ON dept_calendar (start_date);
ALTER TABLE dept_calendar ADD COLUMN IF NOT EXISTS who TEXT;
-- social media insights per month (marketing's monthly Excel): { platforms: { Instagram: {...}, TikTok: {...} }, notes: {...} }
CREATE TABLE IF NOT EXISTS social_insights (month DATE PRIMARY KEY, data JSONB NOT NULL, updated_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
-- leave plans: Tentative (planning) as well as Pending / Approved (= confirmed)
ALTER TABLE dept_leave DROP CONSTRAINT IF EXISTS dept_leave_status_check;
ALTER TABLE dept_leave ADD CONSTRAINT dept_leave_status_check CHECK (status IN ('Pending','Approved','Rejected','Cancelled','Tentative'));

-- WMF events: Strava link and partners; a held event becomes an activation automatically
ALTER TABLE activities ADD COLUMN IF NOT EXISTS strava_url TEXT;
ALTER TABLE activities ADD COLUMN IF NOT EXISTS partners TEXT;
ALTER TABLE activations ADD COLUMN IF NOT EXISTS new_contacts INTEGER;
ALTER TABLE activations ADD COLUMN IF NOT EXISTS aim TEXT;
ALTER TABLE activations ADD COLUMN IF NOT EXISTS auto_sync BOOLEAN NOT NULL DEFAULT FALSE;
-- follow-up surveys after an event
CREATE TABLE IF NOT EXISTS surveys (
  id SERIAL PRIMARY KEY, token TEXT UNIQUE NOT NULL, activity_id TEXT, activation_id INTEGER REFERENCES activations(id) ON DELETE SET NULL,
  title TEXT NOT NULL, open BOOLEAN NOT NULL DEFAULT TRUE, created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS survey_responses (
  id SERIAL PRIMARY KEY, survey_id INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  rating INTEGER CHECK (rating BETWEEN 1 AND 5), again TEXT, first_time TEXT, liked TEXT, improve TEXT, name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- WhatsApp and Strava community sizes, entered once a month
CREATE TABLE IF NOT EXISTS social_counts (
  month DATE NOT NULL, channel TEXT NOT NULL CHECK (channel IN ('whatsapp','strava')), city TEXT NOT NULL CHECK (city IN ('Abu Dhabi','Dubai')),
  members INTEGER NOT NULL CHECK (members >= 0), updated_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (month, channel, city)
);
-- end-of-season surveys (summer / winter), including past ones imported from Microsoft Forms
CREATE TABLE IF NOT EXISTS season_surveys (
  id SERIAL PRIMARY KEY, token TEXT UNIQUE NOT NULL, title TEXT NOT NULL, season TEXT NOT NULL CHECK (season IN ('Summer','Winter','Community')), year INTEGER NOT NULL,
  opened DATE, source TEXT NOT NULL DEFAULT 'app', open BOOLEAN NOT NULL DEFAULT TRUE, questions JSONB NOT NULL, focus TEXT, created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS season_answers (
  id SERIAL PRIMARY KEY, survey_id INTEGER NOT NULL REFERENCES season_surveys(id) ON DELETE CASCADE, answers JSONB NOT NULL, at TIMESTAMPTZ
);
-- rides reported by a city lead (Dubai) through a share link: type, date, headcount and photos
CREATE TABLE IF NOT EXISTS lead_links (
  id SERIAL PRIMARY KEY, token TEXT UNIQUE NOT NULL, label TEXT NOT NULL, city TEXT NOT NULL DEFAULT 'Dubai', active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_used TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS lead_rides (
  id SERIAL PRIMARY KEY, link_id INTEGER REFERENCES lead_links(id) ON DELETE SET NULL, city TEXT NOT NULL DEFAULT 'Dubai',
  ride_type TEXT NOT NULL, title TEXT, ride_date DATE NOT NULL, participants INTEGER NOT NULL CHECK (participants >= 0),
  entered_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lead_rides_date ON lead_rides (ride_date);
CREATE TABLE IF NOT EXISTS lead_photos (
  id SERIAL PRIMARY KEY, ride_id INTEGER NOT NULL REFERENCES lead_rides(id) ON DELETE CASCADE, mime TEXT NOT NULL, data BYTEA NOT NULL, bytes INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- view-only links to the marketing report (no sign-in)
CREATE TABLE IF NOT EXISTS report_links (
  id SERIAL PRIMARY KEY, token TEXT UNIQUE NOT NULL, label TEXT NOT NULL, active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_used TIMESTAMPTZ
);
-- what affected the numbers: a factor (weather, holiday, event…) behind a dip or rise, for a day or a few days, in one area
CREATE TABLE IF NOT EXISTS perf_notes (
  id SERIAL PRIMARY KEY, area TEXT NOT NULL, area_label TEXT, d_from DATE NOT NULL, d_to DATE NOT NULL, factor TEXT NOT NULL, effect TEXT, note TEXT,
  created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS perf_notes_dates ON perf_notes (d_from, d_to);
-- where a ride took place; the default is the usual spot for that ride
CREATE TABLE IF NOT EXISTS ride_venues (
  ride_date DATE NOT NULL, city TEXT NOT NULL, series TEXT NOT NULL, venue TEXT NOT NULL, updated_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (ride_date, city, series)
);
CREATE TABLE IF NOT EXISTS ride_venue_defaults (
  city TEXT NOT NULL, series TEXT NOT NULL, venue TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (city, series)
);
-- marketing's posts and campaigns, linked to an event, with their reach and engagement
CREATE TABLE IF NOT EXISTS marketing_actions (
  id SERIAL PRIMARY KEY, link_id INTEGER REFERENCES report_links(id) ON DELETE SET NULL,
  activation_id INTEGER REFERENCES activations(id) ON DELETE SET NULL, activity_id TEXT,
  channel TEXT NOT NULL, kind TEXT NOT NULL, posted_on DATE NOT NULL, title TEXT, url TEXT,
  reach INTEGER, engagements INTEGER, clicks INTEGER, signups INTEGER, notes TEXT,
  entered_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE marketing_actions ADD COLUMN IF NOT EXISTS other_event TEXT;
ALTER TABLE marketing_actions ADD COLUMN IF NOT EXISTS other_date DATE;
ALTER TABLE marketing_actions ADD COLUMN IF NOT EXISTS other_people INTEGER;
ALTER TABLE marketing_actions ADD COLUMN IF NOT EXISTS metrics JSONB NOT NULL DEFAULT '{}'::jsonb; -- extra metrics per post, e.g. {"Saves": 45, "Shares": 30}
-- the marketing plan for a WMF event ("a:<activation id>" or "e:<activity id>")
CREATE TABLE IF NOT EXISTS marketing_strategies (target TEXT PRIMARY KEY, strategy TEXT NOT NULL, updated_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
-- what the team writes into a report: strategy, what's next
CREATE TABLE IF NOT EXISTS report_notes (
  period TEXT PRIMARY KEY, strategy TEXT, next_steps TEXT, corporate TEXT, updated_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE report_notes ADD COLUMN IF NOT EXISTS mgmt JSONB;
ALTER TABLE report_links ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'marketing';
ALTER TABLE report_links ADD COLUMN IF NOT EXISTS can_edit BOOLEAN NOT NULL DEFAULT false; -- a management link that can also edit the words (e.g. for the manager)
UPDATE report_links SET kind = 'marketing' WHERE kind = 'mkinput'; -- one marketing link: input links became marketing links
-- events that take applications (story + gear needed) instead of a plain sign-up, e.g. Ride It Forward
ALTER TABLE activities ADD COLUMN IF NOT EXISTS apply_form BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE activities ADD COLUMN IF NOT EXISTS apply_until DATE; -- last day to apply
ALTER TABLE participation ADD COLUMN IF NOT EXISTS answers JSONB;  -- the application answers
ALTER TABLE participation ADD COLUMN IF NOT EXISTS selection TEXT; -- Selected / Not selected (blank = to review)
INSERT INTO activities (activity_id, name, activity_type, category, kind, location, status, registration_open, apply_form, event_date, apply_until, notes)
  VALUES ('ACT-RIDE-IT-FORWARD', 'Ride It Forward', 'Event Registration', 'Campaigns & Challenges', 'event', 'Abu Dhabi', 'Active', TRUE, TRUE, '2026-12-06',
    (now() AT TIME ZONE 'Asia/Dubai')::date + 7,
    'Share your gear. Support someone''s cycling journey. Apply to receive donated cycling essentials and start riding with a supportive community.')
  ON CONFLICT (activity_id) DO NOTHING;
INSERT INTO activities (activity_id, name, activity_type, category, kind, location, status, registration_open, event_date, notes)
  VALUES ('ACT-RIDE-IT-FORWARD-DAY', 'Ride It Forward Day', 'Event Registration', 'Community Gatherings', 'event', 'Abu Dhabi', 'Active', TRUE, '2026-12-06',
    'Women-only community ride, then the final of the Hudayriyat Women''s Races series. All women are invited!')
  ON CONFLICT (activity_id) DO NOTHING;
-- Ride It Forward Day on the WMF calendar (Sign up opens the Ride It Forward page)
INSERT INTO calendar_items (title, category, start_date, end_date, location, status, activity_id)
  SELECT 'Ride It Forward Day (women only)', 'wmf_event', '2026-12-06', '2026-12-06', 'Abu Dhabi', 'Confirmed', 'ACT-RIDE-IT-FORWARD-DAY'
  WHERE NOT EXISTS (SELECT 1 FROM calendar_items WHERE activity_id = 'ACT-RIDE-IT-FORWARD-DAY');
-- Ride It Forward gear donations ("Give Your Gear a New Home")
CREATE TABLE IF NOT EXISTS gear_donations (
  id SERIAL PRIMARY KEY, ref TEXT UNIQUE, full_name TEXT NOT NULL, mobile TEXT, email TEXT, items TEXT[] NOT NULL DEFAULT '{}', details TEXT,
  received BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- each Ride It Forward round keeps its own donations: rows from before rounds existed belong to the 6 December round
ALTER TABLE gear_donations ADD COLUMN IF NOT EXISTS edition TEXT;
UPDATE gear_donations SET edition = 'dec6' WHERE edition IS NULL;
-- Festive Ride It Forward, Saturday 19 December 2026: its own applications and event day list (the 6 December lists stay as they were)
INSERT INTO activities (activity_id, name, activity_type, category, kind, location, status, registration_open, apply_form, event_date, apply_until, notes)
  VALUES ('ACT-RIDE-IT-FORWARD-FESTIVE', 'Festive Ride It Forward: apply for gear', 'Event Registration', 'Campaigns & Challenges', 'event', 'Abu Dhabi', 'Active', TRUE, TRUE, '2026-12-19', '2026-12-16',
    'New to cycling? Apply to receive cycling gear. Selected riders get theirs in person at the Festive Ride It Forward, Saturday 19 December, Colnago Caffè, Hudayriyat Island.')
  ON CONFLICT (activity_id) DO NOTHING;
INSERT INTO activities (activity_id, name, activity_type, category, kind, location, status, registration_open, event_date, notes)
  VALUES ('ACT-RIDE-IT-FORWARD-FESTIVE-DAY', 'Festive Ride It Forward', 'Event Registration', 'Community Gatherings', 'event', 'Abu Dhabi', 'Active', TRUE, '2026-12-19',
    'Community ride for all levels at 8:00 AM, festive games at Colnago Caffè at 9:00 AM, then the presentation of cycling gear to our beginner riders.')
  ON CONFLICT (activity_id) DO NOTHING;
-- the 19 December ride already on the WMF calendar: its Sign up opens the Ride It Forward page
UPDATE calendar_items SET activity_id = 'ACT-RIDE-IT-FORWARD-FESTIVE-DAY'
  WHERE start_date = '2026-12-19' AND activity_id IS NULL AND title ILIKE '%ride it forward%'
    AND NOT EXISTS (SELECT 1 FROM calendar_items WHERE activity_id = 'ACT-RIDE-IT-FORWARD-FESTIVE-DAY');
INSERT INTO calendar_items (title, category, start_date, end_date, start_time, location, status, activity_id)
  SELECT 'Festive Ride It Forward – WMF Community Ride', 'wmf_ride', '2026-12-19', '2026-12-19', '08:00', 'Hudayriyat Island', 'Confirmed', 'ACT-RIDE-IT-FORWARD-FESTIVE-DAY'
  WHERE NOT EXISTS (SELECT 1 FROM calendar_items WHERE activity_id = 'ACT-RIDE-IT-FORWARD-FESTIVE-DAY')
    AND NOT EXISTS (SELECT 1 FROM settings WHERE key = 'rifFestiveCalendar');
INSERT INTO settings (key, value) VALUES ('rifFestiveCalendar', 'true') ON CONFLICT (key) DO NOTHING;
-- Festive Ride It Forward wording for beginners: "receive cycling gear" (Rona, 2026-12-11). Only replaces text nobody has edited.
UPDATE activities SET notes = 'New to cycling? Apply to receive cycling gear. Selected riders get theirs in person at the Festive Ride It Forward, Saturday 19 December, Colnago Caffè, Hudayriyat Island.'
  WHERE activity_id = 'ACT-RIDE-IT-FORWARD-FESTIVE' AND notes LIKE 'New to cycling? Apply for donated cycling items.%';
UPDATE activities SET notes = replace(notes, 'presentation of donated items', 'presentation of cycling gear') WHERE activity_id = 'ACT-RIDE-IT-FORWARD-FESTIVE-DAY';
UPDATE settings SET value = jsonb_set(value, '{intro}', to_jsonb('Following the success of Ride It Forward, we''re back to support our beginner riders. Have cycling items that are used but not abused? Give them a new home. New to cycling? Apply to receive cycling gear and start your journey with us.'::text)) WHERE key = 'rideItForwardFestive' AND value->>'intro' = 'Following the success of Ride It Forward, we''re extending the initiative to keep supporting our beginner riders. Have cycling items that are used but not abused? Give them a new home. Just starting out? Apply for donated gear. Then ride, celebrate and share the joy of giving with us on 19 December.';
UPDATE settings SET value = jsonb_set(value, '{day_text}', to_jsonb('Our festive WMF community ride, open to everyone from beginners to advanced. Ride with us, stay for the festive games and cheer on our beginner riders as they receive their cycling gear.'::text)) WHERE key = 'rideItForwardFestive' AND value->>'day_text' = 'Our festive WMF community ride, open to everyone from beginners to advanced. Ride with us, stay for the festive games and cheer on our beginner riders as they receive their donated gear.';
UPDATE settings SET value = jsonb_set(value, '{intro}', to_jsonb('Following the success of Ride It Forward, we''re back to support our beginner riders. Have cycling items that are used but not abused? Give them a new home. New to cycling? Apply and let us know what it would mean for you to receive cycling gear.'::text)) WHERE key = 'rideItForwardFestive' AND value->>'intro' = 'Following the success of Ride It Forward, we''re back to support our beginner riders. Have cycling items that are used but not abused? Give them a new home. New to cycling? Apply to receive cycling gear and start your journey with us.';
-- race watch: external cycling and triathlon races go on the WMF calendar as 'external_race'
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'calendar_items_category_check' AND pg_get_constraintdef(oid) LIKE '%external_race%') THEN
    ALTER TABLE calendar_items DROP CONSTRAINT IF EXISTS calendar_items_category_check;
    ALTER TABLE calendar_items ADD CONSTRAINT calendar_items_category_check CHECK (category IN ('wmf_ride','wmf_event','generic_event','track_closure','external_race'));
  END IF;
END $$;
-- every race the watch has found, so a race staff deleted is not added again
CREATE TABLE IF NOT EXISTS race_watch_seen (
  key TEXT PRIMARY KEY, source TEXT, title TEXT NOT NULL, start_date DATE NOT NULL,
  calendar_item_id INTEGER REFERENCES calendar_items(id) ON DELETE SET NULL, seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- undo: the rows a change touched, as they were before it (see src/undo.js)
CREATE TABLE IF NOT EXISTS undo_log (
  id SERIAL PRIMARY KEY, actor TEXT, label TEXT NOT NULL, ops JSONB NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT now(), undone_at TIMESTAMPTZ, undone_by TEXT
);
CREATE INDEX IF NOT EXISTS undo_log_at ON undo_log (at);
-- a WMF ride that didn't happen (weather, an event on the island…): it isn't a ride held, and its riders aren't absent
CREATE TABLE IF NOT EXISTS ride_cancellations (
  ride_date DATE NOT NULL, city TEXT NOT NULL, series TEXT NOT NULL, activity_id TEXT, reason TEXT NOT NULL, note TEXT,
  created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (ride_date, city, series)
);
-- event follow-up surveys: their own questions (NULL = the standard five) and answers to added questions
ALTER TABLE surveys ADD COLUMN IF NOT EXISTS questions JSONB;
-- scanner links: show mobile, email and emergency contact in Who's coming (off unless an administrator turns it on)
ALTER TABLE scanner_links ADD COLUMN IF NOT EXISTS show_contacts BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE scanner_links ADD COLUMN IF NOT EXISTS require_sign BOOLEAN NOT NULL DEFAULT FALSE; -- after each scan the rider signs with a finger (Wolfi's)
ALTER TABLE scanner_links ADD COLUMN IF NOT EXISTS companies TEXT[]; -- corporate links only: these company codes (NULL = every company)
ALTER TABLE survey_responses ADD COLUMN IF NOT EXISTS answers JSONB;
-- photos in newsletters: served from /nl/img/<token> so they show in the sent email
CREATE TABLE IF NOT EXISTS newsletter_images (
  id SERIAL PRIMARY KEY, token TEXT UNIQUE NOT NULL, newsletter_id INTEGER REFERENCES newsletters(id) ON DELETE SET NULL,
  mime TEXT NOT NULL, data BYTEA NOT NULL, bytes INTEGER NOT NULL, created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- an event whose activation was deleted: it must not be made into an activation again when the list loads
ALTER TABLE activities ADD COLUMN IF NOT EXISTS activation_hidden BOOLEAN NOT NULL DEFAULT FALSE;
-- an event's money: budget, cost lines and income lines ([{item, amount}] in AED), entered by the team or Finance's link
CREATE TABLE IF NOT EXISTS activation_finance (
  activation_id INTEGER PRIMARY KEY REFERENCES activations(id) ON DELETE CASCADE,
  budget NUMERIC(12,2), costs JSONB NOT NULL DEFAULT '[]'::jsonb, income JSONB NOT NULL DEFAULT '[]'::jsonb, notes TEXT,
  updated_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- mystery box guessing game (src/mysterybox.js): riders guess before the ride, staff reveal and pick the winner after it
CREATE TABLE IF NOT EXISTS mystery_boxes (
  id SERIAL PRIMARY KEY, title TEXT NOT NULL, box_date DATE, open BOOLEAN NOT NULL DEFAULT TRUE, answer TEXT, revealed_at TIMESTAMPTZ,
  created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mystery_guesses (
  id SERIAL PRIMARY KEY, box_id INTEGER NOT NULL REFERENCES mystery_boxes(id) ON DELETE CASCADE, name TEXT NOT NULL, mobile TEXT NOT NULL,
  mobile_key TEXT NOT NULL, guess TEXT NOT NULL, winner BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ, UNIQUE (box_id, mobile_key)
);
-- the first box (ride on Sat 19 Dec 2026), so the guessing page works as soon as this is live
INSERT INTO mystery_boxes (title, box_date, created_by) SELECT 'Mystery box', '2026-12-19', 'system' WHERE NOT EXISTS (SELECT 1 FROM mystery_boxes);
-- special-day design on a calendar entry (festive, christmas, halloween, celebration); blank = the usual look
ALTER TABLE calendar_items ADD COLUMN IF NOT EXISTS theme TEXT;
-- once: give the festive, Christmas and Halloween entries their design and put Christmas Day on the calendar (staff can change either afterwards)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM settings WHERE key = 'calendarThemesSeeded') THEN
    UPDATE calendar_items SET theme = 'festive' WHERE theme IS NULL AND title ILIKE '%festive%';
    UPDATE calendar_items SET theme = 'christmas' WHERE theme IS NULL AND title ILIKE '%christmas%';
    UPDATE calendar_items SET theme = 'halloween' WHERE theme IS NULL AND title ILIKE '%halloween%';
    INSERT INTO calendar_items (title, category, start_date, end_date, status, theme)
      SELECT 'Christmas Day', 'generic_event', '2026-12-25', '2026-12-25', 'Confirmed', 'christmas'
      WHERE NOT EXISTS (SELECT 1 FROM calendar_items WHERE start_date = '2026-12-25' AND title ILIKE '%christmas%');
    INSERT INTO settings (key, value) VALUES ('calendarThemesSeeded', '{"at":"2026-12-09"}');
  END IF;
END $$;
`;

const DEFAULT_SETTINGS = {
  // agreed 1 Oct 2026: the test entries are removed; the 1,000-person meet & greet is reported on its own
  excludeEmails: ["rona.mier@auroravisiongroup.com"],
  separateEvents: ["Meet & greet with UAE TEAM ADQ pro rider"],
};

async function migrate() {
  await pool.query(SCHEMA);
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    await pool.query("INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING", [k, JSON.stringify(v)]);
  }
}

async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** Next number for a counter (MEMBER, ATT, EVT, REG). Atomic. */
async function nextNumber(c, name) {
  const r = await c.query(
    "INSERT INTO counters (name, value) VALUES ($1, 1) ON CONFLICT (name) DO UPDATE SET value = counters.value + 1 RETURNING value", [name]);
  return Number(r.rows[0].value);
}

async function audit(c, actor, action, entity, entityId, before, after, reason) {
  await c.query("INSERT INTO audit_log (actor, action, entity, entity_id, before, after, reason) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    [actor || null, action, entity || null, entityId || null, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, reason || null]);
}

async function getSettings(c) {
  const r = await (c || pool).query("SELECT key, value FROM settings");
  const out = { ...DEFAULT_SETTINGS };
  for (const row of r.rows) out[row.key] = row.value;
  return out;
}

module.exports = { pool, migrate, tx, nextNumber, audit, getSettings };
