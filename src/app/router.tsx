import { Route, Routes } from 'react-router'
import { ChangePasswordPage } from '@/features/auth/ChangePasswordPage'
import { LoginPage } from '@/features/auth/LoginPage'
import { RequireAuth, RequireRole, RoleHomeRedirect } from './auth/guards'
import { AdminHome, NotFound, PortalHome } from './pages'

/**
 * Application routes. Rendered inside a router (BrowserRouter in the app, MemoryRouter in tests)
 * and inside <AuthProvider>.
 */
export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<RequireAuth />}>
        <Route path="/" element={<RoleHomeRedirect />} />
        <Route path="/change-password" element={<ChangePasswordPage />} />
        <Route element={<RequireRole role="admin" />}>
          <Route path="/admin/*" element={<AdminHome />} />
        </Route>
        <Route element={<RequireRole role="member" />}>
          <Route path="/portal/*" element={<PortalHome />} />
        </Route>
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  )
}
