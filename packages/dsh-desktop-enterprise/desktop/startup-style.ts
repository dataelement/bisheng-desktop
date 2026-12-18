export function startupStatusStyle(selector: string): string {
  return `
  ${selector} { display: grid; justify-items: center; gap: 8px; outline: none; color: var(--startup-label); }
  /* Blend away the GIF's opaque off-white canvas on both themes. */
  ${selector} img { width: 120px; filter: contrast(1.15); mix-blend-mode: multiply; }
  @media (prefers-color-scheme: dark) {
    ${selector} img { filter: contrast(1.15) invert(1) brightness(1.7); mix-blend-mode: screen; }
  }
  @media (prefers-reduced-motion: reduce) {
    ${selector} img { display: none; }
    ${selector}::before { content: ''; width: 52px; height: 7px; border-radius: 4px;
      box-shadow: 0 15px, 0 30px, 0 45px; background: currentColor; margin-bottom: 45px; }
  }
`
}

export const startupStyle = startupStatusStyle('#verification')
