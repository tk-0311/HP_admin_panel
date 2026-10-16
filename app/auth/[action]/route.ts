import { NextResponse } from 'next/server';
import { beginLogin, completeLogin, HttpError } from '../../../lib/server';
export async function GET(request:Request,{params}:{params:Promise<{action:string}>}) {
 const {action}=await params;
 try {
 if(action==='google') return NextResponse.redirect(await beginLogin(request));
 if(action==='callback') {await completeLogin(new URL(request.url));return NextResponse.redirect(new URL('/admin',request.url));}
 return new NextResponse('Not found',{status:404});
 }catch(e){
  console.error('Admin sign-in failed:',e instanceof Error?e.message:'Unknown error');
  return NextResponse.redirect(new URL(`/login?error=${e instanceof HttpError && e.status===403?'forbidden':'oauth'}`,request.url));
 }
}
