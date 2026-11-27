import { Button } from '@/components/ui/button'

function App() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 bg-background p-6 text-foreground">
      <div className="space-y-2 text-center">
        <h1 className="text-3xl font-semibold tracking-tight">Savings &amp; Lending</h1>
        <p className="text-muted-foreground">Management system — project scaffold</p>
      </div>
      <Button type="button">Get started</Button>
    </main>
  )
}

export default App
