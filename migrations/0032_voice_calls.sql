-- One-to-one audio calls. Signaling is stored as opaque SDP/ICE JSON; audio
-- media never passes through the SKY API or PostgreSQL.
CREATE TABLE IF NOT EXISTS voice_calls (
  call_uuid TEXT PRIMARY KEY,
  conversation_uuid TEXT NOT NULL
    REFERENCES conversations(conversation_uuid) ON DELETE CASCADE,
  caller_account_uuid TEXT NOT NULL
    REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  caller_device_uuid TEXT NOT NULL
    REFERENCES account_devices(device_uuid),
  callee_account_uuid TEXT NOT NULL
    REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  callee_device_uuid TEXT
    REFERENCES account_devices(device_uuid),
  media_kind TEXT NOT NULL DEFAULT 'audio'
    CHECK (media_kind = 'audio'),
  status TEXT NOT NULL DEFAULT 'ringing'
    CHECK (status IN ('ringing', 'accepted', 'declined', 'missed', 'cancelled', 'ended')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  accepted_at INTEGER,
  ended_at INTEGER,
  CHECK (caller_account_uuid <> callee_account_uuid),
  CHECK (expires_at > created_at AND expires_at <= created_at + 120000)
);

-- A user can only participate in one ringing/accepted call at a time.
CREATE UNIQUE INDEX IF NOT EXISTS voice_calls_active_caller
  ON voice_calls(caller_account_uuid)
  WHERE status IN ('ringing', 'accepted');
CREATE UNIQUE INDEX IF NOT EXISTS voice_calls_active_callee
  ON voice_calls(callee_account_uuid)
  WHERE status IN ('ringing', 'accepted');
CREATE INDEX IF NOT EXISTS voice_calls_incoming
  ON voice_calls(callee_account_uuid, status, created_at DESC);
CREATE INDEX IF NOT EXISTS voice_calls_outgoing
  ON voice_calls(caller_account_uuid, status, created_at DESC);

CREATE TABLE IF NOT EXISTS voice_call_signals (
  signal_uuid TEXT PRIMARY KEY,
  call_uuid TEXT NOT NULL
    REFERENCES voice_calls(call_uuid) ON DELETE CASCADE,
  sender_account_uuid TEXT NOT NULL
    REFERENCES accounts(account_uuid) ON DELETE CASCADE,
  sender_device_uuid TEXT NOT NULL
    REFERENCES account_devices(device_uuid),
  signal_type TEXT NOT NULL
    CHECK (signal_type IN ('offer', 'answer', 'ice')),
  payload_json TEXT NOT NULL
    CHECK (length(payload_json) BETWEEN 2 AND 40000),
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS voice_call_signals_single_offer
  ON voice_call_signals(call_uuid)
  WHERE signal_type = 'offer';
CREATE UNIQUE INDEX IF NOT EXISTS voice_call_signals_single_answer
  ON voice_call_signals(call_uuid)
  WHERE signal_type = 'answer';
CREATE INDEX IF NOT EXISTS voice_call_signals_cursor
  ON voice_call_signals(call_uuid, created_at, signal_uuid);

-- A participant cannot be in two active calls, including a crossed caller/callee pair.
CREATE TRIGGER IF NOT EXISTS voice_calls_require_idle_participants
BEFORE INSERT ON voice_calls
WHEN EXISTS (
  SELECT 1 FROM voice_calls active
  WHERE active.status IN ('ringing', 'accepted')
    AND (
      active.caller_account_uuid IN (NEW.caller_account_uuid, NEW.callee_account_uuid)
      OR active.callee_account_uuid IN (NEW.caller_account_uuid, NEW.callee_account_uuid)
    )
)
BEGIN
  SELECT RAISE(ABORT, 'voice_call_participant_already_active');
END;

-- Defense in depth: a call must always belong to exactly two active participants
-- of a direct conversation, and its caller device must be a live device of caller.
CREATE TRIGGER IF NOT EXISTS voice_calls_require_direct_members
BEFORE INSERT ON voice_calls
WHEN NOT EXISTS (
  SELECT 1
  FROM conversations conversation
  INNER JOIN conversation_members caller
    ON caller.conversation_uuid = conversation.conversation_uuid
   AND caller.account_uuid = NEW.caller_account_uuid
  INNER JOIN conversation_members callee
    ON callee.conversation_uuid = conversation.conversation_uuid
   AND callee.account_uuid = NEW.callee_account_uuid
  INNER JOIN account_devices caller_device
    ON caller_device.device_uuid = NEW.caller_device_uuid
   AND caller_device.account_uuid = NEW.caller_account_uuid
   AND caller_device.revoked_at IS NULL
  WHERE conversation.conversation_uuid = NEW.conversation_uuid
    AND conversation.kind = 'direct'
    AND NEW.caller_account_uuid <> NEW.callee_account_uuid
    AND (SELECT COUNT(*) FROM conversation_members members
      WHERE members.conversation_uuid = conversation.conversation_uuid) = 2
)
BEGIN
  SELECT RAISE(ABORT, 'voice_call_requires_two_active_direct_members');
END;

-- The selected answering device must belong to the callee and remain active.
CREATE TRIGGER IF NOT EXISTS voice_calls_answer_device_must_be_active
BEFORE UPDATE OF callee_device_uuid ON voice_calls
WHEN NEW.callee_device_uuid IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM account_devices device
    WHERE device.device_uuid = NEW.callee_device_uuid
      AND device.account_uuid = NEW.callee_account_uuid
      AND device.revoked_at IS NULL
  )
BEGIN
  SELECT RAISE(ABORT, 'voice_call_answer_device_must_be_active');
END;

-- A call signal can only come from the exact device assigned to its participant.
CREATE TRIGGER IF NOT EXISTS voice_call_signals_require_participant_device
BEFORE INSERT ON voice_call_signals
WHEN NOT EXISTS (
  SELECT 1
  FROM voice_calls call
  INNER JOIN account_devices device
    ON device.device_uuid = NEW.sender_device_uuid
   AND device.account_uuid = NEW.sender_account_uuid
   AND device.revoked_at IS NULL
  WHERE call.call_uuid = NEW.call_uuid
    AND (
      (call.caller_account_uuid = NEW.sender_account_uuid
        AND call.caller_device_uuid = NEW.sender_device_uuid)
      OR
      (call.callee_account_uuid = NEW.sender_account_uuid
        AND call.callee_device_uuid = NEW.sender_device_uuid)
    )
    AND (
      (NEW.signal_type = 'offer' AND call.caller_account_uuid = NEW.sender_account_uuid
        AND call.status = 'ringing')
      OR
      (NEW.signal_type = 'answer' AND call.callee_account_uuid = NEW.sender_account_uuid
        AND call.status = 'accepted')
      OR NEW.signal_type = 'ice'
    )
)
BEGIN
  SELECT RAISE(ABORT, 'voice_call_signal_requires_assigned_participant_device');
END;
