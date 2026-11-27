import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import App from '@/App'

describe('<App />', () => {
  it('renders the app heading', () => {
    render(<App />)
    expect(
      screen.getByRole('heading', { level: 1, name: /savings & lending/i }),
    ).toBeInTheDocument()
  })

  it('renders the shadcn Button primitive with Tailwind classes', () => {
    render(<App />)
    const button = screen.getByRole('button', { name: /get started/i })
    expect(button).toHaveAttribute('data-slot', 'button')
    expect(button).toHaveClass('bg-primary', 'text-primary-foreground')
  })

  it('applies Tailwind utility classes on the root layout', () => {
    const { container } = render(<App />)
    expect(container.querySelector('main')).toHaveClass('min-h-screen', 'bg-background')
  })
})
