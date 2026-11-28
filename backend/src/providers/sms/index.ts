import { env } from '../../config/env';

export interface SmsProvider {
  readonly name: string;
  /** Send an OTP. Returns the provider's message reference, if any. */
  sendOtp(phone: string, code: string): Promise<{ providerRef?: string }>;
}

class ConsoleSmsProvider implements SmsProvider {
  readonly name = 'console';
  async sendOtp(phone: string, code: string) {
    console.log(`\n[SMS:console] OTP for ${phone} is ${code}\n`);
    return { providerRef: `console-${Date.now()}` };
  }
}

/** MSG91 OTP API (DLT-registered template required in India). */
class Msg91SmsProvider implements SmsProvider {
  readonly name = 'msg91';
  async sendOtp(phone: string, code: string) {
    const url = new URL('https://control.msg91.com/api/v5/otp');
    url.searchParams.set('template_id', env.MSG91_TEMPLATE_ID ?? '');
    url.searchParams.set('mobile', phone.replace('+', ''));
    url.searchParams.set('otp', code);
    const res = await fetch(url, {
      method: 'POST',
      headers: { authkey: env.MSG91_AUTH_KEY ?? '', 'content-type': 'application/json' },
    });
    const body = (await res.json().catch(() => ({}))) as { type?: string; request_id?: string };
    if (!res.ok || body.type === 'error') throw new Error(`MSG91 send failed (${res.status})`);
    return { providerRef: body.request_id };
  }
}

class TwilioSmsProvider implements SmsProvider {
  readonly name = 'twilio';
  async sendOtp(phone: string, code: string) {
    const sid = env.TWILIO_ACCOUNT_SID ?? '';
    const auth = Buffer.from(`${sid}:${env.TWILIO_AUTH_TOKEN ?? ''}`).toString('base64');
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${auth}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        To: phone,
        From: env.TWILIO_FROM ?? '',
        Body: `${code} is your Classora login code. It expires in 5 minutes.`,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { sid?: string };
    if (!res.ok) throw new Error(`Twilio send failed (${res.status})`);
    return { providerRef: body.sid };
  }
}

export function createSmsProvider(): SmsProvider {
  switch (env.SMS_PROVIDER) {
    case 'msg91':
      return new Msg91SmsProvider();
    case 'twilio':
      return new TwilioSmsProvider();
    default:
      return new ConsoleSmsProvider();
  }
}

export const sms = createSmsProvider();
