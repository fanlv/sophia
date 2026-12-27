import { expect, type APIRequestContext } from '@playwright/test'

export async function addReaderUser(request: APIRequestContext, permissions: string[]) {
  const suffix = Math.random().toString(36).slice(2)
  const username = `reader-${suffix}`
  const roleResponse = await request.post('/api/v1/roles', { data: { name: username, permissions } })
  expect(roleResponse.ok(), await roleResponse.text()).toBe(true)
  const { role } = await roleResponse.json() as { role: { id: string; version: number } }
  const password = `initial-${suffix}-1`
  const created = await request.post('/api/v1/users', {
    data: { username, displayName: username, password, roleIds: [role.id] },
  })
  expect(created.ok(), await created.text()).toBe(true)
  const login = await request.post('/api/v1/auth/login', { data: { username, password } })
  expect(login.ok(), await login.text()).toBe(true)
  const secret = await login.json() as { csrfToken: string }
  const changed = await request.put('/api/v1/auth/password', {
    headers: { Cookie: login.headers()['set-cookie'].split(';')[0], 'X-CSRF-Token': secret.csrfToken },
    data: { currentPassword: password, newPassword: `updated-${suffix}-2` },
  })
  expect(changed.ok(), await changed.text()).toBe(true)
  const { csrfToken, user } = await changed.json() as { csrfToken: string; user: { id: string; version: number } }
  return {
    userId: user.id,
    headers: { Cookie: changed.headers()['set-cookie'].split(';')[0], 'X-CSRF-Token': csrfToken },
    async dispose() {
      expect((await request.delete(`/api/v1/users/${user.id}`, { data: { version: user.version } })).ok()).toBe(true)
      expect((await request.delete(`/api/v1/roles/${role.id}`, { data: { version: role.version } })).ok()).toBe(true)
    },
  }
}
