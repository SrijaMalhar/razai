import { defineAuth } from '@aws-amplify/backend';

/**
 * Email sign-in. Anyone who signs up is a volunteer. Coordinators and shelter caretakers
 * are given their role by the seed script (or a coordinator), never by themselves.
 */
export const auth = defineAuth({
  loginWith: { email: true },
  userAttributes: {
    givenName: { required: false, mutable: true },
  },
  groups: ['coordinator', 'caretaker', 'volunteer'],
});
