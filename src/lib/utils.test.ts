import { describe, expect, it } from 'vitest'
import { cn } from '@/lib/utils'

describe('cn()', () => {
  it('joins class names', () => {
    expect(cn('px-2', 'py-1')).toBe('px-2 py-1')
  })

  it('drops falsy and conditional values', () => {
    const disabled = false as boolean
    expect(
      cn('base', disabled && 'opacity-50', null, undefined, { active: true, hidden: false }),
    ).toBe('base active')
  })

  it('resolves conflicting Tailwind utilities with the last one winning', () => {
    expect(cn('px-2 text-sm', 'px-4')).toBe('text-sm px-4')
    expect(cn('bg-primary', ['bg-destructive'])).toBe('bg-destructive')
  })
})
