import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeSignupDomain, signupDomainPayload, signupPolicyPayload } from '../lib/signup-domains';

test('normalizes case, whitespace and an optional leading @', () => {
 for (const domain of ['columbia.edu',' COLUMBIA.EDU ','@Columbia.edu']) assert.equal(normalizeSignupDomain(domain),'columbia.edu');
 for (const domain of ['student.columbia.edu','school-name.ac.uk','xn--bcher-kva.example','a.example']) assert.equal(normalizeSignupDomain(domain),domain);
});
test('rejects email addresses, URLs, wildcards, malformed labels and oversized domains', () => {
 for (const domain of [null,{},[],'','localhost','name@columbia.edu','https://columbia.edu','*.columbia.edu','@@columbia.edu','columbia.edu:443','bad_domain.edu','-bad.edu','bad-.edu','bad..edu','bad.edu.','bad.e','127.0.0.1', 'x'.repeat(64)+'.edu',('x'.repeat(63)+'.').repeat(4)+'edu']) assert.throws(()=>normalizeSignupDomain(domain));
 assert.throws(()=>signupDomainPayload(null));
 assert.throws(()=>signupDomainPayload({}));
 assert.deepEqual(signupDomainPayload({domain:'@Columbia.EDU',id:'ignored',updated_by:'ignored'}),{domain:'columbia.edu'});
});
test('signup restriction updates require an explicit boolean', () => {
 assert.deepEqual(signupPolicyPayload({restrictSignup:true}),{restrict_signup:true});
 assert.deepEqual(signupPolicyPayload({restrictSignup:false}),{restrict_signup:false});
 for(const value of [null,{},[],{restrictSignup:'false'},{restrictSignup:0}]) assert.throws(()=>signupPolicyPayload(value));
});

