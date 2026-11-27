import { BrowserRouter } from 'react-router'
import { AuthProvider } from '@/app/auth/AuthProvider'
import { AppRoutes } from '@/app/router'

function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </AuthProvider>
  )
}

export default App
