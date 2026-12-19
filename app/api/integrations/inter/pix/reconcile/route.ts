import { handleInterPixNotice } from '@/lib/inter-pix-receiver';

export const runtime = 'nodejs';
export const maxDuration = 60;
export const POST = handleInterPixNotice;
