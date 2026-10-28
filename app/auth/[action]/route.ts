import { NextResponse } from 'next/server';
import { beginLogin, completeLogin, HttpError } from '../../../lib/server';
import { adminDestination, adminLoginPath } from '../../../lib/admin-navigation';
export async function GET(request:Request,{params}:{params:Promise<{action:string}>}) {
 const {action}=await params;
 const next=adminDestination(new URL(request.url).searchParams.get('next'));
 try {
 if(action==='google') return NextResponse.redirect(await beginLogin(request));
 if(action==='callback') {await completeLogin(new URL(request.url));return NextResponse.redirect(new URL(next,request.url));}
 return new NextResponse('Not found',{status:404});
 }catch(e){
  console.error('Admin sign-in failed:',e instanceof Error?e.message:'Unknown error');
  return NextResponse.redirect(new URL(adminLoginPath(next,e instanceof HttpError && e.status===403?'forbidden':'oauth'),request.url));
 }
}
