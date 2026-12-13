import { NextRequest } from 'next/server';
import { handle } from '@/lib/router';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

type P = { params: Promise<{ path: string[] }> };
const go = async (req: NextRequest, { params }: P) => handle(req, (await params).path || []);
export const GET = go;
export const POST = go;
export const PATCH = go;
export const PUT = go;
export const DELETE = go;
