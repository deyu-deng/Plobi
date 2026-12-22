#!/usr/bin/env node
/**
 * Zero-dependency stdio MCP server for local video inspection and editing via ffmpeg/ffprobe.
 * Uses argument arrays with execFile (never shell strings).
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const TOOLS = [
  {
    name: 'video_probe',
    description: 'Inspect video metadata (duration, resolution, codec, fps, audio streams, bitrate) via ffprobe.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path to the video file.' }
      },
      required: ['path']
    }
  },
  {
    name: 'video_extract_frame',
    description: 'Extract a single frame image (PNG or JPG) from a video at a given timestamp.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path to the source video.' },
        time: { type: 'string', description: 'Timestamp in seconds or HH:MM:SS (default: 0).' },
        output: { type: 'string', description: 'Optional output image path (.png or .jpg).' }
      },
      required: ['path']
    }
  },
  {
    name: 'video_trim',
    description: 'Trim a video segment between start and end/duration.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path to the source video.' },
        start: { type: 'string', description: 'Start timestamp (seconds or HH:MM:SS).' },
        end: { type: 'string', description: 'End timestamp (optional if duration is given).' },
        duration: { type: 'string', description: 'Clip duration in seconds or HH:MM:SS.' },
        output: { type: 'string', description: 'Optional output video path.' },
        copy: { type: 'boolean', description: 'Use stream copy (-c copy) for fast lossless cuts (default: true).' }
      },
      required: ['path', 'start']
    }
  },
  {
    name: 'video_extract_audio',
    description: 'Extract the audio track from a video file into .m4a, .mp3, or .wav.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path to the source video.' },
        format: { type: 'string', enum: ['m4a', 'mp3', 'wav'], description: 'Output audio format (default: m4a).' },
        output: { type: 'string', description: 'Optional output audio path.' }
      },
      required: ['path']
    }
  },
  {
    name: 'video_transcode',
    description: 'Transcode or resize a video file (e.g. mp4, webm, mov).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path to the source video.' },
        output: { type: 'string', description: 'Optional output video path.' },
        format: { type: 'string', enum: ['mp4', 'webm', 'mov', 'mkv'], description: 'Target container (default: mp4).' },
        width: { type: 'number', description: 'Optional target width (height auto-scaled, divisible by 2).' },
        crf: { type: 'number', description: 'Optional quality CRF (default: 23 for x264, 30 for vp9).' }
      },
      required: ['path']
    }
  },
  {
    name: 'video_gif',
    description: 'Convert a short video segment to an animated GIF preview.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path to the source video.' },
        start: { type: 'string', description: 'Start timestamp (default: 0).' },
        duration: { type: 'string', description: 'Duration in seconds (default: 5).' },
        fps: { type: 'number', description: 'Frames per second (default: 12).' },
        width: { type: 'number', description: 'Output width in pixels (default: 480).' },
        output: { type: 'string', description: 'Optional output .gif path.' }
      },
      required: ['path']
    }
  }
]

function requireInputFile(rawPath) {
  const resolved = path.resolve(String(rawPath || '').trim())
  if (!resolved || !fs.existsSync(resolved)) {
    throw new Error(`Input video not found: ${rawPath}`)
  }
  return resolved
}

function defaultOutputPath(inputPath, suffix, ext) {
  const dir = path.dirname(inputPath)
  const base = path.basename(inputPath, path.extname(inputPath))
  return path.join(dir, `${base}${suffix}.${ext.replace(/^\./, '')}`)
}

async function runTool(name, args = {}) {
  const input = requireInputFile(args.path)

  if (name === 'video_probe') {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'quiet',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      input
    ], { maxBuffer: 8 * 1024 * 1024 })
    return JSON.parse(stdout)
  }

  if (name === 'video_extract_frame') {
    const time = String(args.time ?? '0')
    const out = args.output ? path.resolve(String(args.output)) : defaultOutputPath(input, '_frame', 'png')
    await execFileAsync('ffmpeg', [
      '-y', '-ss', time, '-i', input, '-frames:v', '1', '-q:v', '2', out
    ])
    return { ok: true, output: out, time }
  }

  if (name === 'video_trim') {
    const start = String(args.start ?? '0')
    const ext = path.extname(input).replace(/^\./, '') || 'mp4'
    const out = args.output ? path.resolve(String(args.output)) : defaultOutputPath(input, '_trimmed', ext)
    const cmd = ['-y', '-ss', start, '-i', input]
    if (args.end) cmd.push('-to', String(args.end))
    else if (args.duration) cmd.push('-t', String(args.duration))
    if (args.copy !== false) {
      cmd.push('-c', 'copy')
    } else {
      cmd.push('-c:v', 'libx264', '-c:a', 'aac')
    }
    cmd.push(out)
    await execFileAsync('ffmpeg', cmd, { maxBuffer: 8 * 1024 * 1024 })
    return { ok: true, output: out, start, end: args.end ?? null, duration: args.duration ?? null }
  }

  if (name === 'video_extract_audio') {
    const fmt = ['m4a', 'mp3', 'wav'].includes(String(args.format)) ? String(args.format) : 'm4a'
    const out = args.output ? path.resolve(String(args.output)) : defaultOutputPath(input, '_audio', fmt)
    const codecArgs =
      fmt === 'mp3' ? ['-vn', '-c:a', 'libmp3lame', '-q:a', '2']
        : fmt === 'wav' ? ['-vn', '-c:a', 'pcm_s16le']
          : ['-vn', '-c:a', 'aac', '-b:a', '192k']
    await execFileAsync('ffmpeg', ['-y', '-i', input, ...codecArgs, out])
    return { ok: true, output: out, format: fmt }
  }

  if (name === 'video_transcode') {
    const fmt = ['mp4', 'webm', 'mov', 'mkv'].includes(String(args.format)) ? String(args.format) : 'mp4'
    const out = args.output ? path.resolve(String(args.output)) : defaultOutputPath(input, '_transcoded', fmt)
    const cmd = ['-y', '-i', input]
    if (Number.isFinite(Number(args.width)) && Number(args.width) > 0) {
      cmd.push('-vf', `scale=${Math.max(2, Math.round(Number(args.width) / 2) * 2)}:-2`)
    }
    if (fmt === 'webm') {
      cmd.push('-c:v', 'libvpx-vp9', '-crf', String(args.crf ?? 30), '-b:v', '0', '-c:a', 'libopus')
    } else {
      cmd.push('-c:v', 'libx264', '-crf', String(args.crf ?? 23), '-pix_fmt', 'yuv420p', '-c:a', 'aac')
    }
    cmd.push(out)
    await execFileAsync('ffmpeg', cmd, { maxBuffer: 8 * 1024 * 1024 })
    return { ok: true, output: out, format: fmt }
  }

  if (name === 'video_gif') {
    const start = String(args.start ?? '0')
    const duration = String(args.duration ?? '5')
    const fps = Math.max(1, Math.min(30, Number(args.fps ?? 12)))
    const width = Math.max(120, Math.min(1280, Math.round(Number(args.width ?? 480))))
    const out = args.output ? path.resolve(String(args.output)) : defaultOutputPath(input, '_preview', 'gif')
    await execFileAsync('ffmpeg', [
      '-y', '-ss', start, '-t', duration, '-i', input,
      '-vf', `fps=${fps},scale=${width}:-1:flags=lanczos`,
      out
    ])
    return { ok: true, output: out, start, duration, fps, width }
  }

  throw new Error(`Unknown tool: ${name}`)
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`)
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

rl.on('line', async line => {
  const trimmed = line.trim()
  if (!trimmed) return
  let req
  try {
    req = JSON.parse(trimmed)
  } catch {
    return
  }
  const { id, method, params } = req
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'file-handler-video', version: '0.1.0' }
      }
    })
    return
  }
  if (method === 'notifications/initialized') {
    return
  }
  if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
    return
  }
  if (method === 'tools/call') {
    try {
      const data = await runTool(params?.name, params?.arguments)
      send({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] }
      })
    } catch (err) {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }]
        }
      })
    }
    return
  }
  if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } })
  }
})
