import fs from 'fs';
import { demoFields } from './demoVideos';
import dotenv from 'dotenv';
import path from 'path';
import { render } from 'ejs';
import { Resend } from 'resend';
import { signal } from './healthSignals';
// import { resend } from '../config/resend';

dotenv.config();

// The Resend key comes only from the RESEND_API_KEY environment variable.
// If it is missing, emails are not sent (and the server says so in the logs),
// but nothing else breaks. Never write a key into the code: anyone who can read
// the repository could send email as aligntraits.com.
let resendClient: Resend | null = null;
const getResend = (): Resend | null => {
  if (resendClient) return resendClient;
  const key = process.env.RESEND_API_KEY;
  if (!key) return null;
  resendClient = new Resend(key);
  return resendClient;
};

if (!process.env.RESEND_API_KEY) {
  console.error('RESEND_API_KEY is not set. Emails will not be sent.');
}

const STUDENT_DEMO_TEMPLATES = ['welcomeEmail', 'welcome-unverified-email'];

export const sendMail = async ({
  from = 'AlignTraits <no-reply@aligntraits.com>',
  recipients,
  subject,
  templateName,
  templateInfo,
}: {
  from?: string;
  subject: string;
  templateName: string;
  templateInfo: Record<string, any>;
  recipients: [string];
}) => {
  try {
    const resend = getResend();
    if (!resend) {
      signal('emails', false, recipients[0]);
      return {
        ok: false,
        status: 500,
        message: 'Email is not configured (RESEND_API_KEY is missing)',
      };
    }
    const template = fs.readFileSync(
      path.join('src', 'views', 'email', `${templateName}.ejs`),
      'utf8'
    );
    // Welcome emails carry the student demo (21 Dec 2026).
    const demo = STUDENT_DEMO_TEMPLATES.includes(templateName) && !templateInfo?.demoUrl ? demoFields('student') : {};
    const html = render(template, { ...demo, ...templateInfo });

    const { data, error } = await resend.emails.send({
      from,
      subject,
      html,
      to: recipients,
    });

    if (error) {
      console.error('Resend error details:', error);
      // One wrong address is that person's typing, not a problem with our emails.
      if (!/invalid.*(to|email|address|recipient)/i.test(`${error.name} ${error.message}`)) signal('emails', false, recipients[0]);
      return {
        ok: false,
        status: 500,
        message: error.message || 'Something went wrong',
        error: error, // Include error object for debugging
      };
    }

    signal('emails', true);
    return {
      ok: true,
      status: 200,
      message: 'Email sent successful',
      data,
    };
  } catch (error) {
    console.error('SendMail error:', error);
    signal('emails', false, recipients[0]);
    throw error;
  }
};

// old Function to send an email using Resend
// export const sendMail = async ({
//   from = 'AlignTraits <no-reply@aligntraits.com>',
//   recipients,
//   subject,
//   templateName,
//   templateInfo,
// }: {
//   from?: string;
//   subject: string;
//   templateName: string;
//   templateInfo: Record<string, any>;
//   recipients: [string];
// }) => {
//   try {
//     console.log('Sending an email...');
//     // Read and render the EJS template
//     const template = fs.readFileSync(
//       path.join('src', 'views', 'email', `${templateName}.ejs`),
//       'utf8'
//     );
//     const html = render(template, { ...templateInfo });

//     const { data, error } = await resend.emails.send({
//       from,
//       subject,
//       html,
//       to: recipients, // recipients,
//     });

//     if (error) {
//       return {
//         ok: false,
//         status: 500,
//         message: 'Something went wrong',
//       };
//     }

//     console.log({ data });
//     return {
//       ok: true,
//       status: 200,
//       message: 'Email sent successful',
//     };
//   } catch (error) {
//     throw error;
//   }
// };

/**
 * The sign up email: a 6 digit code the student types on the sign up page (8 Dec 2026).
 * The code is in the subject so it shows in the phone's notification.
 */
export const sendConfirmationEmail = async ({
  name,
  email,
  otp,
  minutes,
}: {
  name: string;
  email: string;
  otp: string;
  minutes: number;
}) => {
  try {
    return await sendMail({
      recipients: [email],
      subject: `Your AlignTraits code: ${otp}`,
      templateName: 'welcomeEmail',
      templateInfo: {
        name: name || '',
        email,
        code: otp,
        minutes,
        host: process.env.BACKEND_URL || 'http://localhost:3000',
      },
    });
  } catch (e) {
    throw e;
  }
};

export const sendResetPasswordEmail = async ({
  name,
  email,
  token,
  next,
}: {
  name: string;
  email: string;
  token: string;
  /** Where to send the person after the new password is saved (staff: their own sign in page). */
  next?: '/admin/login' | '/school-portal/login';
}) => {
  try {
    const url = new URL('/reset-password', process.env.WEBSITE_URL);

    url.searchParams.append('email', email);
    url.searchParams.append('token', token ?? '');
    if (next) url.searchParams.append('next', next);

    return await sendMail({
      recipients: [email],
      subject: 'Reset Password? It happens',
      templateName: 'resetPasswordEmail',
      templateInfo: {
        name,
        email,
        url: url.toString(),
        host: process.env.BACKEND_URL || 'http://localhost:3000',
      },
    });
  } catch (e) {
    throw e;
  }
};

// For visitors who used the quiz, a check or a payment before they had a password.
export const sendSetPasswordEmail = async ({
  name,
  email,
  token,
}: {
  name: string;
  email: string;
  token: string;
}) => {
  const url = new URL('/setup-password', process.env.WEBSITE_URL);
  url.searchParams.append('email', email);
  url.searchParams.append('token', token);

  return sendMail({
    recipients: [email],
    subject: `${token} is your AlignTraits code`,
    templateName: 'setPasswordEmail',
    templateInfo: {
      name,
      email,
      code: token,
      url: url.toString(),
      host: process.env.BACKEND_URL || 'http://localhost:3000',
    },
  });
};

// new mails services

export const sendAdminCreateEmail = async ({
  name,
  email,
  password,
}: {
  name: string;
  email: string;
  password: string;
}) => {
  try {
    return await sendMail({
      recipients: [email],
      subject: 'Welcome to AlignTraits Admin Panel!',
      templateName: 'adminCreateEmail',
      templateInfo: {
        name,
        email,
        password, // Pass password instead of OTP
        host: process.env.BACKEND_URL || 'http://localhost:3000',
      },
    });
  } catch (e) {
    throw e;
  }
};

export const sendAdminUpdateEmail = async ({
  name,
  email,
}: {
  name: string;
  email: string;
}) => {
  try {
    return await sendMail({
      recipients: [email],
      subject: 'Your Admin Profile Has Been Updated',
      templateName: 'adminUpdateEmail',
      templateInfo: {
        name,
        email,
        host: process.env.BACKEND_URL || 'http://localhost:3000',
      },
    });
  } catch (e) {
    throw e;
  }
};

export const sendAdminDeleteEmail = async ({
  name,
  email,
}: {
  name: string;
  email: string;
}) => {
  try {
    return await sendMail({
      recipients: [email],
      subject: 'Your Admin Profile Has Been Deleted',
      templateName: 'adminDeleteEmail',
      templateInfo: {
        name,
        email,
        host: process.env.BACKEND_URL || 'http://localhost:3000',
      },
    });
  } catch (e) {
    throw e;
  }
};
