import crypto from 'node:crypto';
import { pool } from '../db/mysql.js';
import { sendVendorStatusEmail, sendNotificationEmail } from './mailer.js';

export async function createNotification(
  { userId, type, title, body, vendorRequestId = null },
  runner = pool
) {
  if (!userId) return null;
  const id = `notif_${crypto.randomUUID()}`;
  await runner.query(
    `INSERT INTO notifications (id, user_id, type, title, body, vendor_request_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, NOW())`,
    [id, userId, type, title, body, vendorRequestId]
  );
  return id;
}

export async function notifyVendorStatusChange({
  request,
  status,
  comment = null,
  vendorEmail,
  vendorUserId,
  locale = 'fr',
}, runner = pool) {
  const titles = {
    APPROVED: 'Dossier approuvé',
    REJECTED: 'Dossier refusé',
    MISSING_INFORMATION: 'Complément d\'information requis',
  };

  const title = titles[status] || `Mise à jour du statut : ${status}`;
  const body = comment
    ? `Votre dossier a changé de statut (${status}). Commentaire : ${comment}`
    : `Votre dossier a changé de statut (${status}).`;

  if (vendorUserId) {
    await createNotification(
      {
        userId: vendorUserId,
        type: `STATUS_${status}`,
        title,
        body,
        vendorRequestId: request.id,
      },
      runner
    );
  }

  if (vendorEmail) {
    try {
      await sendVendorStatusEmail({
        to: vendorEmail,
        status,
        comment,
        locale,
      });
    } catch (err) {
      console.error('[NotificationService] Échec envoi email au fournisseur:', err.message);
    }
  }
}

export async function notifyRequesterStatusChange({
  request,
  oldStatus,
  newStatus,
  requesterId,
}, runner = pool) {
  if (!requesterId) return;

  const title = `Mise à jour de dossier (${newStatus})`;
  const body = `Le dossier pour le projet ${request.project_name || request.project_id} est passé de ${oldStatus} à ${newStatus}.`;

  await createNotification(
    {
      userId: requesterId,
      type: 'REQUEST_STATUS_UPDATED',
      title,
      body,
      vendorRequestId: request.id,
    },
    runner
  );

  try {
    const [rows] = await runner.query('SELECT email FROM users WHERE id = ?', [requesterId]);
    if (rows.length > 0 && rows[0].email) {
      await sendNotificationEmail({
        to: rows[0].email,
        subject: `Taima — ${title}`,
        message: body,
      });
    }
  } catch (err) {
    console.error('[NotificationService] Échec envoi email au demandeur:', err.message);
  }
}

export async function notifyAgentsNewRequest({ request }, runner = pool) {
  try {
    // Tous les agents associés au projet du dossier
    const [agents] = await runner.query(
      `SELECT DISTINCT u.id, u.email
       FROM users u
       JOIN user_projects up ON u.id = up.user_id
       WHERE LOWER(u.role) = 'agent' AND u.status = 'ACTIVE' AND up.project_id = ?`,
      [request.project_id]
    );

    for (const agent of agents) {
      await createNotification(
        {
          userId: agent.id,
          type: 'NEW_REQUEST_TO_REVIEW',
          title: 'Nouveau dossier à traiter',
          body: `Un nouveau dossier fournisseur a été soumis et attend votre prise en charge.`,
          vendorRequestId: request.id,
        },
        runner
      );
    }
  } catch (err) {
    console.error('[NotificationService] Erreur notification agents:', err.message);
  }
}

export async function notifyManagersRequestReady({ request }, runner = pool) {
  try {
    // Tous les managers actifs
    const [managers] = await runner.query(
      `SELECT id, email FROM users WHERE LOWER(role) = 'manager' AND status = 'ACTIVE'`
    );

    for (const manager of managers) {
      await createNotification(
        {
          userId: manager.id,
          type: 'REQUEST_AWAITING_APPROVAL',
          title: 'Dossier prêt pour approbation finale',
          body: `Un dossier a été validé au niveau 1 par l'Agent et requiert votre validation finale.`,
          vendorRequestId: request.id,
        },
        runner
      );
    }
  } catch (err) {
    console.error('[NotificationService] Erreur notification managers:', err.message);
  }
}

export async function getUserNotifications(userId, { unreadOnly = false, limit = 20 } = {}) {
  let sql = `SELECT * FROM notifications WHERE user_id = ?`;
  const params = [userId];

  if (unreadOnly) {
    sql += ` AND read_at IS NULL`;
  }

  sql += ` ORDER BY created_at DESC LIMIT ?`;
  params.push(Number(limit) || 20);

  const [rows] = await pool.query(sql, params);
  const [countRows] = await pool.query(
    `SELECT COUNT(*) as unreadCount FROM notifications WHERE user_id = ? AND read_at IS NULL`,
    [userId]
  );

  return {
    notifications: rows,
    unreadCount: Number(countRows[0]?.unreadCount || 0),
  };
}

export async function markNotificationAsRead(id, userId) {
  await pool.query(
    `UPDATE notifications SET read_at = NOW() WHERE id = ? AND user_id = ?`,
    [id, userId]
  );
}

export async function markAllNotificationsAsRead(userId) {
  await pool.query(
    `UPDATE notifications SET read_at = NOW() WHERE user_id = ? AND read_at IS NULL`,
    [userId]
  );
}
