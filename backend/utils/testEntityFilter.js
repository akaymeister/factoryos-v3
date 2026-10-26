'use strict';

const TEST_USER_PATTERNS = [
  /^permission_tester$/i,
  /^gate2a_/i,
  /^test_/i,
  /^temp_/i,
  /^viewer$/i
];

const TEST_ROLE_SLUGS = new Set(['gate2a_test_permission']);
const TEST_POSITION_CODES = new Set(['gate2a_test_pos']);

function isTestUsername(username) {
  const u = String(username || '');
  return TEST_USER_PATTERNS.some((re) => re.test(u));
}

function isTestRoleSlug(slug) {
  return TEST_ROLE_SLUGS.has(String(slug || ''));
}

function isTestPositionCode(code) {
  return TEST_POSITION_CODES.has(String(code || ''));
}

function shouldIncludeTest(includeTest) {
  return includeTest === '1' || includeTest === 'true' || includeTest === true;
}

module.exports = {
  isTestUsername,
  isTestRoleSlug,
  isTestPositionCode,
  shouldIncludeTest,
  TEST_ROLE_SLUGS,
  TEST_POSITION_CODES
};
