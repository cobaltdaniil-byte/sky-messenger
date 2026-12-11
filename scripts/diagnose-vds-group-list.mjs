import { Pool } from "pg";
import { translateD1Query } from "../server/postgres-sql.ts";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.log("[vds] GROUP_LIST_QUERY=SKIPPED; DATABASE_URL is unavailable");
  process.exit(0);
}

const pool = new Pool({ connectionString, max: 1 });
const diagnosticAccountUuid = "00000000-0000-4000-8000-000000000000";

const schemaProbe = `
  SELECT COUNT(*) AS installed
  FROM sqlite_master
  WHERE type = 'table'
    AND name IN (
      'conversation_groups',
      'conversation_group_devices',
      'conversation_group_pending_invites'
    )
`;

const groupConversationQuery = `
  SELECT * FROM (
    SELECT c.conversation_uuid, c.kind, c.created_at,
      CASE WHEN c.kind = 'direct' THEN other.public_id ELSE NULL END AS other_public_id,
      CASE WHEN c.kind = 'direct' THEN other.display_name ELSE NULL END AS other_display_name,
      CASE WHEN c.kind = 'direct' THEN other.is_verified ELSE NULL END AS other_verified,
      CASE WHEN c.kind = 'direct' THEN avatar.updated_at ELSE NULL END AS other_avatar_updated_at,
      group_info.group_name,
      group_info.created_by_device_uuid,
      creator.public_id AS created_by_public_id,
      (SELECT COUNT(*) FROM conversation_members members
        WHERE members.conversation_uuid = c.conversation_uuid) AS member_count,
      (SELECT envelope_json FROM encrypted_messages m
        WHERE m.conversation_uuid = c.conversation_uuid
        ORDER BY m.created_at DESC LIMIT 1) AS latest_envelope,
      CASE
        WHEN COALESCE((SELECT MAX(delivery.created_at) FROM mls_deliveries delivery
          WHERE delivery.conversation_uuid = c.conversation_uuid
            AND delivery.packet_type = 'application'), 0) >
             COALESCE((SELECT MAX(message.created_at) FROM encrypted_messages message
          WHERE message.conversation_uuid = c.conversation_uuid), 0)
        THEN (SELECT MAX(delivery.created_at) FROM mls_deliveries delivery
          WHERE delivery.conversation_uuid = c.conversation_uuid
            AND delivery.packet_type = 'application')
        ELSE (SELECT MAX(message.created_at) FROM encrypted_messages message
          WHERE message.conversation_uuid = c.conversation_uuid)
      END AS latest_message_at
    FROM conversation_members mine
    JOIN conversations c ON c.conversation_uuid = mine.conversation_uuid
    LEFT JOIN conversation_members theirs
      ON c.kind = 'direct'
     AND theirs.conversation_uuid = c.conversation_uuid
     AND theirs.account_uuid <> mine.account_uuid
    LEFT JOIN accounts other ON other.account_uuid = theirs.account_uuid
    LEFT JOIN account_profile_avatars avatar ON avatar.account_uuid = other.account_uuid
    LEFT JOIN conversation_groups group_info
      ON group_info.conversation_uuid = c.conversation_uuid
    LEFT JOIN accounts creator ON creator.account_uuid = c.created_by
    WHERE mine.account_uuid = ?
  ) AS conversation_rows
  ORDER BY COALESCE(latest_message_at, created_at) DESC LIMIT 100
`;

try {
  const schema = await pool.query(
    translateD1Query(schemaProbe),
  );
  const installed = Number(schema.rows[0]?.installed ?? 0);
  console.log("[vds] GROUP_LIST_SCHEMA_FLAG=" + (installed === 3 ? "true" : "false") +
    "; tables_visible=" + installed + "/3");

  if (installed !== 3) {
    console.log("[vds] GROUP_LIST_QUERY=SKIPPED; group schema flag is false");
    process.exitCode = 0;
  } else {
    const translated = translateD1Query(groupConversationQuery);
    const queryResult = await pool.query(translated, [diagnosticAccountUuid]);
    console.log("[vds] GROUP_LIST_QUERY=OK; rows_for_sentinel=0; selected_columns=" +
      (queryResult.fields?.length ?? 0));
  }
} catch (error) {
  const value = error && typeof error === "object"
    ? error as { code?: unknown; message?: unknown; name?: unknown }
    : {};
  const code = typeof value.code === "string" && /^[A-Z0-9]{5}$/.test(value.code)
    ? value.code
    : "UNKNOWN";
  const message = typeof value.message === "string"
    ? value.message.replace(/[\\r\\n]+/g, " ").slice(0, 300)
    : "unknown error";
  console.log("[vds] GROUP_LIST_QUERY=FAILED; code=" + code + "; error=" + message);
  // Diagnostic only: it must never prevent the regular app from deploying.
} finally {
  await pool.end();
}
