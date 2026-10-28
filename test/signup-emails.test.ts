import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeSignupEmail, signupEmailPayload } from '../lib/signup-emails';

test('normalizes email case and outside whitespace, preserving plus tags and dots', () => {
 assert.equal(normalizeSignupEmail(' Person.Name+tag@Example.EDU '),'person.name+tag@example.edu');
 assert.equal(normalizeSignupEmail("O'Brien@example.edu"),"o'brien@example.edu");
 assert.notEqual(normalizeSignupEmail('person+tag@example.edu'),normalizeSignupEmail('person@example.edu'));
 assert.notEqual(normalizeSignupEmail('first.last@example.edu'),normalizeSignupEmail('firstlast@example.edu'));
});
test('rejects wildcard entries, URLs, multiple addresses and malformed or oversized emails', () => {
 for(const email of [null,{},[],'','example.edu','@example.edu','*@example.edu','person@*.edu','https://person@example.edu','mailto:person@example.edu','person@@example.edu','person@example.edu,other@example.edu','Name <person@example.edu>','.person@example.edu','person.@example.edu','per..son@example.edu','person@localhost','person@127.0.0.1','person@-bad.edu','person@bad..edu','x'.repeat(65)+'@example.edu','x'.repeat(64)+'@'+('a'.repeat(63)+'.').repeat(3)+'edu']) assert.throws(()=>normalizeSignupEmail(email));
});
test('email mutations expose only the normalized email field', () => {
 assert.deepEqual(signupEmailPayload({email:' PERSON@example.edu ',id:'ignored',updated_by:'ignored'}),{email:'person@example.edu'});
 for(const value of [null,{},[],{email:42}]) assert.throws(()=>signupEmailPayload(value));
});

