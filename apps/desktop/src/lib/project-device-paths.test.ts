import { describe, expect, it } from 'vitest'

import {
  deviceFolderPath,
  devicePathPart,
  deviceTargetLabel,
  isDeviceFolderPath,
  remotePathUnder
} from './project-device-paths'

describe('remotePathUnder', () => {
  it('falls back to the mount root when nothing is typed', () => {
    expect(remotePathUnder('D:/', '')).toBe('D:/')
    expect(remotePathUnder(' D:/Projects ', '   ')).toBe('D:/Projects')
  })

  it('appends a bare segment to the root', () => {
    expect(remotePathUnder('D:/', 'Courses')).toBe('D:/Courses')
    expect(remotePathUnder('D:/', '/Courses')).toBe('D:/Courses')
    expect(remotePathUnder('D:/', '\\Courses')).toBe('D:/Courses')
    expect(remotePathUnder('/home/me/work', 'repo')).toBe('/home/me/work/repo')
  })

  it('keeps a typed absolute path as-is', () => {
    expect(remotePathUnder('D:/', 'E:/Courses/x')).toBe('E:/Courses/x')
    expect(remotePathUnder('/home/me/work', '/srv/data')).toBe('/srv/data')
  })

  it('reads a leading slash on a drive root as the top of that drive', () => {
    expect(remotePathUnder('D:/', '/Courses')).toBe('D:/Courses')
    expect(remotePathUnder('D:', '/Courses')).toBe('D:/Courses')
  })

  it('does not double the separator when the root already ends in one', () => {
    expect(remotePathUnder('/home/me/work/', 'repo')).toBe('/home/me/work/repo')
    expect(remotePathUnder('D:\\', 'Courses')).toBe('D:/Courses')
  })
})

describe('deviceFolderPath', () => {
  it('encodes the device as a scheme prefix', () => {
    expect(deviceFolderPath('win01', 'D:/Courses')).toBe('win01://D:/Courses')
  })
})

describe('deviceTargetLabel', () => {
  it('names where the bytes actually live', () => {
    expect(deviceTargetLabel({ host: 'turtlelet', remote_root: 'D:/', user: 'xgbc' })).toBe('xgbc@turtlelet:D:/')
  })
})

describe('isDeviceFolderPath', () => {
  it('recognises the `<device>://` encoding and nothing else', () => {
    expect(isDeviceFolderPath('win01://D:/Courses')).toBe(true)
    expect(isDeviceFolderPath('/Users/ciel/Projects/Plobi')).toBe(false)
    expect(isDeviceFolderPath('D:/Courses')).toBe(false)
    expect(isDeviceFolderPath('')).toBe(false)
  })
})

describe('devicePathPart', () => {
  it('drops the scheme so the list can show the path the user knows', () => {
    expect(devicePathPart('win01://D:/Courses')).toBe('D:/Courses')
    expect(devicePathPart('/Users/ciel/Projects/Plobi')).toBe('/Users/ciel/Projects/Plobi')
  })
})
