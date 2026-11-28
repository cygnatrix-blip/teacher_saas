import { env } from '../../config/env';

export interface TemplateMessage {
  to: string; // E.164
  template: string; // pre-approved template name
  params: string[]; // body variables {{1}}, {{2}} …
  language?: string;
}

export interface WhatsAppProvider {
  readonly name: string;
  sendTemplate(msg: TemplateMessage): Promise<{ providerRef: string }>;
}

/** Dev/test: prints and records messages instead of sending. */
export class MockWhatsAppProvider implements WhatsAppProvider {
  readonly name = 'mock';
  readonly sent: TemplateMessage[] = [];
  async sendTemplate(msg: TemplateMessage) {
    this.sent.push(msg);
    if (env.NODE_ENV !== 'test') {
      console.log(`[WhatsApp:mock] → ${msg.to} ${msg.template}(${msg.params.join(' | ')})`);
    }
    return { providerRef: `mock-${Date.now()}-${this.sent.length}` };
  }
}

/** WhatsApp Business Cloud API (Meta). */
class MetaWhatsAppProvider implements WhatsAppProvider {
  readonly name = 'meta';
  async sendTemplate(msg: TemplateMessage) {
    const res = await fetch(`https://graph.facebook.com/v20.0/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.WHATSAPP_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: msg.to.replace('+', ''),
        type: 'template',
        template: {
          name: msg.template,
          language: { code: msg.language ?? 'en' },
          components: [{ type: 'body', parameters: msg.params.map((text) => ({ type: 'text', text })) }],
        },
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { message: string } };
    if (!res.ok) throw new Error(body.error?.message ?? `WhatsApp send failed (${res.status})`);
    return { providerRef: body.messages?.[0]?.id ?? '' };
  }
}

export const whatsapp: WhatsAppProvider =
  env.WHATSAPP_PROVIDER === 'meta' ? new MetaWhatsAppProvider() : new MockWhatsAppProvider();
