import { describe, expect, it } from 'vitest'
import { enterpriseImageRequestTarget } from '../packages/dsh-desktop-enterprise/index.js'
import { MAX_IMAGE_BYTES } from '../packages/dsh-desktop-enterprise/request-images.js'

describe('enterprise image request target', () => {
  it('uses the broker per-image cap as both harness byte fields', () => {
    const target = enterpriseImageRequestTarget({ width: 800, height: 600 })
    expect(target).toEqual({
      width: 800,
      height: 600,
      maxImageBytes: MAX_IMAGE_BYTES,
      imageTargetBytes: MAX_IMAGE_BYTES
    })
    expect(target).not.toHaveProperty('maxBytes')
    expect(MAX_IMAGE_BYTES).toBe(5 * 1024 * 1024)
  })

  it('keeps projected dimensions inside the pixel budget', () => {
    const target = enterpriseImageRequestTarget({ width: 8000, height: 6000 })
    expect(Number.isSafeInteger(target.width) && target.width > 0).toBe(true)
    expect(Number.isSafeInteger(target.height) && target.height > 0).toBe(true)
    expect(target.width * target.height).toBeLessThanOrEqual(4_194_304)
    expect(target.imageTargetBytes).toBeLessThanOrEqual(target.maxImageBytes)
  })
})
