import { Pool } from "pg";
import { translateD1Query } from "../server/postgres-sql.ts";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.log("[vds] MESSAGING_SQL_PROBES=SKIPPED; DATABASE_URL is unavailable");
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

const contactListQuery = `
  SELECT cr.status, cr.created_at,
    a.public_id AS other_public_id, a.display_name AS other_display_name,
    a.is_verified AS other_verified, avatar.updated_at AS other_avatar_updated_at,
    CASE WHEN cr.requester_uuid = ? THEN 'outgoing' ELSE 'incoming' END AS direction
  FROM contact_requests cr
  JOIN accounts a ON a.account_uuid =
    CASE WHEN cr.requester_uuid = ? THEN cr.recipient_uuid ELSE cr.requester_uuid END
  LEFT JOIN account_profile_avatars avatar ON avatar.account_uuid = a.account_uuid
  WHERE NOT EXISTS (
    SELECT 1 FROM admin_principals principal
    WHERE principal.opaque_user_identifier = a.account_uuid
  )
    AND (cr.requester_uuid = ? OR cr.recipient_uuid = ?)
  ORDER BY cr.created_at DESC LIMIT 200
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

async function probe(name, sql, values) {
  try {
    const result = await pool.query(translateD1Query(sql), values);
    console.log("[vds] " + name + "=OK; rows_for_sentinel=" + result.rowCount +
      "; selected_columns=" + (result.fields?.length ?? 0));
    return true;
  } catch (error) {
    const value = error && typeof error === "object" ? error : {};
    const code = typeof value.code === "string" && /^[A-Z0-9]{5}$/.test(value.code)
      ? value.code
      : "UNKNOWN";
    const message = typeof value.message === "string"
      ? value.message.replace(/\s+/g, " ").slice(0, 300)
      : "unknown error";
    console.log("[vds] " + name + "=FAILED; code=" + code + "; error=" + message);
    return false;
  }
}

try {
  const schema = await pool.query(translateD1Query(schemaProbe));
  const installed = Number(schema.rows[0]?.installed ?? 0);
  const groupsAvailable = installed === 3;
  console.log("[vds] GROUP_LIST_SCHEMA_FLAG=" + String(groupsAvailable) +
    "; tables_visible=" + installed + "/3");

  await probe(
    "CONTACT_LIST_QUERY",
    contactListQuery,
    [diagnosticAccountUuid, diagnosticAccountUuid, diagnosticAccountUuid, diagnosticAccountUuid],
  );

  if (groupsAvailable) {
    await probe("GROUP_LIST_QUERY", groupConversationQuery, [diagnosticAccountUuid]);

    // Exercise the same JSON alias-aggregation and creator metadata used by
    // GET /api/v1/conversations/:id/members. Use one real group internally,
    // but never print its conversation/account identifiers or member details.
    const groupContext = await pool.query(`
      SELECT c.conversation_uuid, c.created_by
      FROM conversations c
      INNER JOIN conversation_groups group_info
        ON group_info.conversation_uuid = c.conversation_uuid
      WHERE c.kind = 'group'
      ORDER BY c.created_at
      LIMIT 1
    `);
    const sampleGroup = groupContext.rows[0];
    if (sampleGroup) {
      const groupMembersRosterQuery = `
        SELECT account.public_id, account.display_name,
          COALESCE((
            SELECT json_group_array(alias.alias_public_id)
            FROM account_public_id_aliases alias
            WHERE alias.account_uuid = account.account_uuid
          ), '[]') AS identity_public_ids_json,
          CASE WHEN account.account_uuid = ? THEN 'owner' ELSE 'member' END AS role,
          CASE
            WHEN EXISTS (
              SELECT 1 FROM conversation_group_devices joined
              WHERE joined.conversation_uuid = member.conversation_uuid
                AND joined.account_uuid = member.account_uuid
            ) THEN 'joined'
            WHEN pending.account_uuid IS NOT NULL THEN 'pending'
            ELSE 'not_joined'
          END AS status
        FROM conversation_members member
        INNER JOIN accounts account ON account.account_uuid = member.account_uuid
        LEFT JOIN conversation_group_pending_invites pending
          ON pending.conversation_uuid = member.conversation_uuid
         AND pending.account_uuid = member.account_uuid
        WHERE member.conversation_uuid = ?
        ORDER BY member.joined_at, account.public_id
      `;
      await probe("GROUP_MEMBERS_ROSTER_QUERY", groupMembersRosterQuery, [
        sampleGroup.created_by,
        sampleGroup.conversation_uuid,
      ]);

      const groupMembersMetadataQuery = `
        SELECT c.created_by, group_info.created_by_device_uuid,
          EXISTS (
            SELECT 1 FROM account_devices device
            WHERE device.device_uuid = group_info.created_by_device_uuid
              AND device.account_uuid = c.created_by
              AND device.revoked_at IS NULL
          ) AS creator_device_active,
          EXISTS (
            SELECT 1 FROM conversation_group_devices joined
            WHERE joined.conversation_uuid = c.conversation_uuid
              AND joined.account_uuid = c.created_by
              AND joined.device_uuid = group_info.created_by_device_uuid
          ) AS creator_device_joined
        FROM conversations c
        INNER JOIN conversation_groups group_info
          ON group_info.conversation_uuid = c.conversation_uuid
        WHERE c.conversation_uuid = ? AND c.kind = 'group'
      `;
      await probe("GROUP_MEMBERS_METADATA_QUERY", groupMembersMetadataQuery, [
        sampleGroup.conversation_uuid,
      ]);
    } else {
      console.log("[vds] GROUP_MEMBERS_ROSTER_QUERY=SKIPPED; no group row exists");
    }

    // Inspect only per-group MLS join progress counts. Do not emit group IDs,
    // account IDs, device IDs, SKY IDs, names, ciphertext or key material.
    const rejoinStates = await pool.query(`
      SELECT
        row_number() OVER (ORDER BY c.created_at, c.conversation_uuid) AS group_slot,
        COALESCE((
          SELECT COUNT(DISTINCT joined.account_uuid)
          FROM conversation_group_devices joined
          INNER JOIN account_devices device
            ON device.device_uuid = joined.device_uuid
           AND device.account_uuid = joined.account_uuid
           AND device.revoked_at IS NULL
          WHERE joined.conversation_uuid = c.conversation_uuid
        ), 0) AS joined_accounts,
        COALESCE((
          SELECT COUNT(*)
          FROM conversation_group_devices joined
          INNER JOIN account_devices device
            ON device.device_uuid = joined.device_uuid
           AND device.account_uuid = joined.account_uuid
           AND device.revoked_at IS NULL
          WHERE joined.conversation_uuid = c.conversation_uuid
        ), 0) AS active_joined_devices,
        COALESCE((
          SELECT COUNT(*)
          FROM conversation_group_devices joined
          INNER JOIN account_devices device
            ON device.device_uuid = joined.device_uuid
           AND device.account_uuid = joined.account_uuid
          WHERE joined.conversation_uuid = c.conversation_uuid
            AND device.revoked_at IS NOT NULL
        ), 0) AS revoked_membership_rows,
        CASE
          WHEN pending.account_uuid IS NULL THEN 'none'
          WHEN pending.device_uuid IS NULL THEN 'waiting_for_key_package'
          ELSE 'waiting_for_welcome_ack'
        END AS invite_stage,
        CASE
          WHEN pending.account_uuid IS NULL THEN 'no_pending_invite'
          WHEN pending.device_welcome_delivery_uuid IS NOT NULL THEN 'device_welcome_created'
          WHEN pending.welcome_delivery_uuid IS NOT NULL THEN 'welcome_created'
          WHEN pending.commit_delivery_uuid IS NOT NULL THEN 'commit_created_welcome_missing'
          WHEN pending.key_package_uuid IS NOT NULL THEN 'key_package_claimed_commit_missing'
          ELSE 'waiting_for_key_package'
        END AS invitation_progress,
        COALESCE((
          SELECT COUNT(*)
          FROM mls_key_packages package
          INNER JOIN account_devices device
            ON device.device_uuid = package.device_uuid
           AND device.account_uuid = package.account_uuid
           AND device.revoked_at IS NULL
          WHERE package.account_uuid = pending.account_uuid
            AND package.claimed_at IS NULL
            AND package.expires_at > (extract(epoch from now()) * 1000)::bigint
            AND NOT EXISTS (
              SELECT 1 FROM conversation_group_devices joined
              WHERE joined.conversation_uuid = c.conversation_uuid
                AND joined.account_uuid = package.account_uuid
                AND joined.device_uuid = package.device_uuid
            )
        ), 0) AS available_rejoin_key_packages,
        COALESCE((
          SELECT COUNT(*)
          FROM conversation_group_devices joined
          INNER JOIN account_devices device
            ON device.device_uuid = joined.device_uuid
           AND device.account_uuid = joined.account_uuid
           AND device.revoked_at IS NULL
          WHERE joined.conversation_uuid = c.conversation_uuid
            AND joined.account_uuid = pending.account_uuid
        ), 0) AS active_source_devices,
        COALESCE((
          SELECT COUNT(*)
          FROM mls_device_welcome_deliveries welcome
          WHERE welcome.conversation_uuid = c.conversation_uuid
            AND welcome.recipient_uuid = pending.account_uuid
            AND welcome.recipient_device_uuid = pending.device_uuid
            AND welcome.expires_at > (extract(epoch from now()) * 1000)::bigint
            AND welcome.delivered_at IS NULL
        ), 0) AS unacknowledged_device_welcomes
      FROM conversations c
      LEFT JOIN conversation_group_pending_invites pending
        ON pending.conversation_uuid = c.conversation_uuid
      WHERE c.kind = 'group'
      ORDER BY c.created_at, c.conversation_uuid
    `);
    console.log("[vds] MLS_GROUP_REJOIN_STATE=" + JSON.stringify(
      rejoinStates.rows.map((row) => ({
        groupSlot: Number(row.group_slot),
        joinedAccounts: Number(row.joined_accounts),
        activeJoinedDevices: Number(row.active_joined_devices),
        revokedMembershipRows: Number(row.revoked_membership_rows),
        inviteStage: row.invite_stage,
        invitationProgress: row.invitation_progress,
        availableRejoinKeyPackages: Number(row.available_rejoin_key_packages),
        activeSourceDevices: Number(row.active_source_devices),
        unacknowledgedDeviceWelcomes: Number(row.unacknowledged_device_welcomes),
      })),
    ));
  } else {
    console.log("[vds] GROUP_LIST_QUERY=SKIPPED; group schema flag is false");
  }
} catch (error) {
  const value = error && typeof error === "object" ? error : {};
  const code = typeof value.code === "string" && /^[A-Z0-9]{5}$/.test(value.code)
    ? value.code
    : "UNKNOWN";
  const message = typeof value.message === "string"
    ? value.message.replace(/\s+/g, " ").slice(0, 300)
    : "unknown error";
  console.log("[vds] MESSAGING_SQL_PROBES=FAILED; code=" + code + "; error=" + message);
  // Diagnostic only: it must never prevent the regular app from deploying.
} finally {
  await pool.end();
}
