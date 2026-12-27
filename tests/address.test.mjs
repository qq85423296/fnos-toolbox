import assert from 'node:assert/strict'
import test from 'node:test'
import {
  formatHost,
  isPrivateIPv4,
  lanAddressContext,
  parseOrigin,
  pickLanIPv4,
  requestOrigin,
} from '../app/scripts/lib/address.mjs'

test('识别私有 IPv4 并按网卡类型选择局域网地址', () => {
  assert.equal(isPrivateIPv4('192.168.1.20'), true)
  assert.equal(isPrivateIPv4('10.0.0.5'), true)
  assert.equal(isPrivateIPv4('172.16.0.5'), true)
  assert.equal(isPrivateIPv4('172.32.0.5'), false)
  assert.equal(isPrivateIPv4('8.8.8.8'), false)
  const interfaces = {
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    docker0: [{ address: '172.17.0.1', family: 'IPv4', internal: false }],
    enp1s0: [{ address: '192.168.50.2', family: 'IPv4', internal: false }],
    wlan0: [{ address: '10.0.0.9', family: 'IPv4', internal: false }],
  }
  assert.equal(pickLanIPv4(interfaces), '192.168.50.2')
  assert.equal(pickLanIPv4({
    docker0: [{ address: '172.17.0.1', family: 'IPv4', internal: false }],
  }), '172.17.0.1')
  assert.equal(pickLanIPv4({}), null)
})

test('请求来源与局域网地址上下文不依赖写死的 IP', () => {
  assert.equal(parseOrigin('https://nas.example.com/app'), 'https://nas.example.com')
  assert.equal(parseOrigin('javascript:alert(1)'), null)
  const req = {
    headers: {
      'x-forwarded-proto': 'https, http',
      'x-forwarded-host': 'remote.example.com, local',
      host: '127.0.0.1:5666',
    },
  }
  assert.equal(requestOrigin(req, 'http://fallback'), 'https://remote.example.com')
  assert.equal(requestOrigin({ headers: { host: 'bad host' } }, 'http://fallback'), 'http://fallback')

  const interfaces = {
    eth0: [{ address: '192.168.50.2', family: 'IPv4', internal: false }],
  }
  const detected = lanAddressContext({ env: {}, interfaces, req })
  assert.equal(detected.ip, '192.168.50.2')
  assert.equal(detected.lanOrigin, 'http://192.168.50.2:5666')

  const overridden = lanAddressContext({
    env: { PORT_RELAY_LAN_IP: '10.20.30.40', PORT_RELAY_LAN_ORIGIN: 'https://nas.local:5667' },
    interfaces,
    req,
  })
  assert.equal(overridden.ip, '10.20.30.40')
  assert.equal(overridden.lanOrigin, 'https://nas.local:5667')
  assert.equal(formatHost('2001:db8::1'), '[2001:db8::1]')
  assert.equal(formatHost('192.168.1.2'), '192.168.1.2')
})
