// A short-lived visual check to slow basic form automation. It is not an
// identity proof. Machine-readable answers must never travel with the image.
import { randomInt } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'

// Rounded strokes on a 12 x 20 grid. Avoid relying on fonts in the container.
const strokes = [
  [[6,0,3,1,1,5,1,15,3,19,6,20,9,19,11,15,11,5,9,1,6,0]],
  [[2,5,7,0,7,20],[2,20,12,20]],
  [[1,5,2,2,5,0,8,0,11,3,11,6,10,9,1,20,12,20]],
  [[1,2,5,0,8,0,11,3,11,6,9,9,5,10,9,10,12,13,12,16,9,19,6,20,3,19,1,17]],
  [[9,20,9,0,0,14,13,14]],
  [[11,0,2,0,1,9,5,8,8,8,11,11,11,16,9,19,6,20,3,19,1,17]],
  [[10,1,7,0,4,1,1,7,1,15,3,19,6,20,9,19,11,16,11,12,8,9,5,9,1,12]],
  [[0,0,12,0,4,20]],
  [[6,10,2,7,1,4,3,1,6,0,9,1,11,4,10,7,6,10,1,13,1,17,3,19,6,20,9,19,11,17,11,13,6,10]],
  [[2,19,6,20,9,18,11,13,11,5,9,1,6,0,3,1,1,5,1,8,4,11,7,11,11,8]]
]
function integer(n) {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}
function chunk(name, data) {
  const bytes = Buffer.concat([Buffer.from(name), data])
  return Buffer.concat([integer(data.length), bytes, integer(crc32(bytes))])
}

export function captchaImage(digits) {
  const width = 168, height = 58, stride = 1 + 3 * width
  const pixels = Buffer.alloc(stride * height, 0)
  const dot = (x, y, color) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return
    const i = y * stride + 1 + x * 3
    pixels[i] = color[0]
    pixels[i + 1] = color[1]
    pixels[i + 2] = color[2]
  }
  for (let y = 0; y < height; ++y) {
    for (let x = 0; x < width; ++x) dot(x, y, [239, 245, 255])
  }
  for (let i = 0; i < 550; i++) dot(randomInt(width), randomInt(height), [147, 178, 221])
  for (let n = 0; n < 4; ++n) {
    const mid = 25 + 39 * n + randomInt(-3, 4)
    const rise = height / 2 + randomInt(-3, 4)
    const skew = randomInt(-32, 33) / 100
    const scale = randomInt(164, 196) / 100
    const ink = [randomInt(24, 55), randomInt(56, 94), randomInt(128, 172)]
    const phase = randomInt(64) / 10
    for (const path of strokes[digits[n]]) {
      for (let i = 2; i < path.length; i += 2) {
        for (let step = 0; step <= 80; step++) {
          const u = step / 80
          const a = (1 - u) * path[i - 2] + u * path[i] - 6
          const b = (1 - u) * path[i - 1] + u * path[i + 1] - 10
          const x = Math.round(mid + scale * a + b * skew + Math.sin(b / 4 + phase))
          const y = Math.round(rise + scale * b - a * skew + Math.cos(a / 4 + phase))
          for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) {
            if (dx * dx + dy * dy <= 5) dot(x + dx, y + dy, ink)
          }
        }
      }
    }
  }
  for (let i = 0; i < 3; ++i) {
    const phase = randomInt(64) / 10
    for (let x = 0; x < width; x++) {
      dot(x, Math.round(15 + i * 14 + 10 * Math.sin(x / 19 + phase)), [116, 157, 211])
    }
  }
  const header = Buffer.concat([integer(width), integer(height), Buffer.from([8, 2, 0, 0, 0])])
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))
  ]).toString('base64')
}
