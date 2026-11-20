import nodemailer from 'nodemailer';
import config from '../config.js';

let transporter = null;

export function getMailerTransporter() {
  if (transporter) return transporter;

  if (config.mail.transport === 'smtp' && config.mail.smtpHost) {
    transporter = nodemailer.createTransport({
      host: config.mail.smtpHost,
      port: config.mail.smtpPort,
      secure: config.mail.smtpPort === 465,
      auth: {
        user: config.mail.smtpUser,
        pass: config.mail.smtpPass,
      },
    });
  } else {
    // Console transport pour le développement
    transporter = {
      sendMail: async (options) => {
        console.log('\n=================== [MAIL DÉVELOPPEMENT] ===================');
        console.log(`De: ${options.from || config.mail.mailFrom}`);
        console.log(`À: ${options.to}`);
        console.log(`Sujet: ${options.subject}`);
        console.log('--- Contenu Texte ---');
        console.log(options.text);
        if (options.html) {
          console.log('--- Contenu HTML disponible ---');
        }
        console.log('============================================================\n');
        return { messageId: `mock_${Date.now()}` };
      },
    };
  }

  return transporter;
}

export async function sendEmail({ to, subject, text, html }) {
  const mail = getMailerTransporter();
  return mail.sendMail({
    from: config.mail.mailFrom,
    to,
    subject,
    text,
    html,
  });
}

// ------------------------------------------------------------------
// Modèles d'emails localisés
// ------------------------------------------------------------------

export async function sendVendorInvitationEmail({ to, inviterName, projectName, acceptUrl, locale = 'fr' }) {
  const templates = {
    fr: {
      subject: `Invitation à finaliser votre dossier fournisseur TUI Group (${projectName})`,
      text: `Bonjour,\n\n${inviterName} vous invite à créer votre espace Fournisseur Taima pour le projet ${projectName}.\n\nVeuillez accéder au lien sécurisé suivant pour finaliser votre dossier :\n${acceptUrl}\n\nCe lien unique est valable pendant 7 jours.\n\nCordialement,\nL'équipe Master Data Finance TUI Group`,
    },
    en: {
      subject: `Invitation to complete your TUI Group supplier onboarding (${projectName})`,
      text: `Hello,\n\n${inviterName} has invited you to set up your Taima Vendor profile for project ${projectName}.\n\nPlease access the following secure link to complete your onboarding:\n${acceptUrl}\n\nThis unique link is valid for 7 days.\n\nBest regards,\nTUI Group Master Data Finance Team`,
    },
    ar: {
      subject: `دعوة لإتمام ملف المورد الخاص بك لدى TUI Group (${projectName})`,
      text: `مرحباً،\n\nيدعوك ${inviterName} لإنشاء حساب المورد الخاص بك على منصة Taima للمشروع ${projectName}.\n\nيرجى استخدام الرابط الآمن التالي لإكمال ملفك:\n${acceptUrl}\n\nهذا الرابط صالح لمدة 7 أيام فقط.\n\nمع أطيب التحيات،\nفريق إدارة البيانات المالية - TUI Group`,
    },
  };

  const t = templates[locale] || templates.fr;
  return sendEmail({
    to,
    subject: t.subject,
    text: t.text,
    html: `<div style="font-family: Arial, sans-serif; padding: 20px; color: #14213D;">
      <h2 style="color: #0B3D91;">TUI Group — Plateforme Taima</h2>
      <p>${t.text.replace(/\n\n/g, '</p><p>').replace(/\n/g, '<br/>')}</p>
      <p style="margin-top: 24px;">
        <a href="${acceptUrl}" style="background-color: #1558C0; color: #FFFFFF; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block;">
          Accéder à mon espace fournisseur
        </a>
      </p>
    </div>`,
  });
}

export async function sendRequesterApprovedEmail({ to, fullName, locale = 'fr' }) {
  const templates = {
    fr: {
      subject: 'Votre compte Demandeur Taima a été activé',
      text: `Bonjour ${fullName},\n\nVotre compte Demandeur sur la plateforme Taima a été validé par un administrateur.\nVous pouvez désormais vous connecter : ${config.appUrl}/login\n\nCordialement,\nL'équipe TUI Group`,
    },
    en: {
      subject: 'Your Taima Requester account has been approved',
      text: `Hello ${fullName},\n\nYour Requester account on the Taima platform has been validated by an administrator.\nYou can now sign in at: ${config.appUrl}/login\n\nBest regards,\nTUI Group Team`,
    },
    ar: {
      subject: 'تم تفعيل حساب الطالب الخاص بك على Taima',
      text: `مرحباً ${fullName}،\n\nتمت الموافقة على حساب الطالب الخاص بك من قبل المسؤول.\nيمكنك الآن تسجيل الدخول: ${config.appUrl}/login\n\nتحياتنا،\nفريق TUI Group`,
    },
  };

  const t = templates[locale] || templates.fr;
  return sendEmail({ to, subject: t.subject, text: t.text });
}

export async function sendPasswordResetEmail({ to, resetUrl, locale = 'fr' }) {
  const templates = {
    fr: {
      subject: 'Réinitialisation de votre mot de passe Taima',
      text: `Bonjour,\n\nVous avez demandé la réinitialisation de votre mot de passe.\nVeuillez cliquer sur ce lien (valable 30 minutes) :\n${resetUrl}\n\nSi vous n'êtes pas à l'origine de cette demande, vous pouvez ignorer cet e-mail.`,
    },
    en: {
      subject: 'Password reset for your Taima account',
      text: `Hello,\n\nYou requested a password reset.\nPlease click this link (valid for 30 minutes):\n${resetUrl}\n\nIf you did not make this request, you can safely ignore this email.`,
    },
    ar: {
      subject: 'إعادة تعيين كلمة المرور لمنصة Taima',
      text: `مرحباً،\n\nلقد طلبت إعادة تعيين كلمة المرور الخاصة بك.\nيرجى النقر على الرابط التالي (صالح لمدة 30 دقيقة):\n${resetUrl}\n\nإذا لم تكن صاحب هذا الطلب، يمكنك تجاهل هذا البريد.`,
    },
  };

  const t = templates[locale] || templates.fr;
  return sendEmail({ to, subject: t.subject, text: t.text });
}

export async function sendVendorStatusEmail({ to, status, comment, locale = 'fr' }) {
  const titles = {
    APPROVED: {
      fr: 'Félicitations, votre dossier Fournisseur a été approuvé',
      en: 'Congratulations, your Vendor file has been approved',
      ar: 'تهانينا، تمت الموافقة على ملف المورد الخاص بك',
    },
    REJECTED: {
      fr: 'Notification : Votre dossier Fournisseur a été refusé',
      en: 'Notification: Your Vendor file has been rejected',
      ar: 'إشعار: تم رفض ملف المورد الخاص بك',
    },
    MISSING_INFORMATION: {
      fr: 'Action requise : Complément d\'information demandé pour votre dossier',
      en: 'Action required: Additional information requested for your file',
      ar: 'إجراء مطلوب: طلب معلومات إضافية لملفك',
    },
  };

  const subject = (titles[status] && titles[status][locale]) || titles[status]?.fr || `Mise à jour de votre dossier (${status})`;
  const text = `Bonjour,\n\nVotre dossier Fournisseur sur la plateforme Taima a fait l'objet d'une mise à jour de statut : ${status}.\n` +
    (comment ? `\nRemarque de l'équipe : ${comment}\n` : '') +
    `\nVous pouvez consulter votre dossier sur la plateforme : ${config.appUrl}/vendor\n\nCordialement,\nL'équipe Master Data Finance TUI Group`;

  return sendEmail({
    to,
    subject,
    text,
    html: `<div style="font-family: Arial, sans-serif; padding: 20px; color: #14213D;">
      <h2 style="color: #0B3D91;">TUI Group — Plateforme Taima</h2>
      <p>Votre dossier Fournisseur a changé de statut : <strong>${status}</strong></p>
      ${comment ? `<div style="background: #F6F8FC; border-left: 4px solid #1558C0; padding: 12px; margin: 16px 0;"><strong>Remarque :</strong> ${comment}</div>` : ''}
      <p><a href="${config.appUrl}/vendor" style="background-color: #1558C0; color: #FFFFFF; padding: 10px 20px; text-decoration: none; border-radius: 6px; display: inline-block;">Accéder à mon espace</a></p>
    </div>`,
  });
}

export async function sendNotificationEmail({ to, subject, message }) {
  return sendEmail({
    to,
    subject,
    text: `${message}\n\nAccédez à la plateforme : ${config.appUrl}`,
    html: `<div style="font-family: Arial, sans-serif; padding: 20px; color: #14213D;">
      <h3 style="color: #0B3D91;">Notification Taima</h3>
      <p>${message}</p>
      <p><a href="${config.appUrl}" style="color: #1558C0;">Se connecter à Taima</a></p>
    </div>`,
  });
}





