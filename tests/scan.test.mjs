import assert from 'node:assert/strict'
import test from 'node:test'
import {
  classifyOwner,
  classifyReachability,
  parseDockerPorts,
  parseDockerPsOutput,
  parseManifest,
  parseSsOutput,
  summarize,
  typeLabel,
} from '../app/scripts/lib/scan.mjs'

test('解析飞牛应用 manifest 和本机监听端口', () => {
  const manifest = parseManifest('appname = moogo\ndisplay_name = 牛达 MooGo\nservice_port = 9800\nversion = 1.3.23\n')
  assert.deepEqual(manifest, {
    appname: 'moogo',
    display_name: '牛达 MooGo',
    version: '1.3.23',
    service_port: '9800',
  })
  const ss = [
    'State Recv-Q Send-Q Local Address:Port Peer Address:Port Process',
    'LISTEN 0 0 0.0.0.0:8080 0.0.0.0:* users:(("nginx",pid=123,fd=6),("nginx",pid=124,fd=6))',
    'LISTEN 0 0 127.0.0.1:9800 0.0.0.0:* users:(("python3",pid=555,fd=3))',
    'LISTEN 0 0 [::]:6000 [::]:* users:(("myapp",pid=777,fd=9))',
  ].join('\n')
  const ports = parseSsOutput(ss)
  assert.equal(ports.length, 3)
  assert.deepEqual(ports[0], { proto: 'tcp', addr: '0.0.0.0', port: 8080, state: 'LISTEN', pid: 123, process: 'nginx', local_addr: '0.0.0.0:8080' })
  assert.equal(ports[1].addr, '127.0.0.1')
  assert.equal(ports[1].port, 9800)
  assert.equal(ports[2].addr, '::')
  assert.equal(ports[2].port, 6000)
})

test('解析 Docker 端口映射与容器列表', () => {
  const mappings = parseDockerPorts('0.0.0.0:5000->5000/tcp, :::5000->5000/tcp, 0.0.0.0:5432->5432/tcp')
  assert.deepEqual(mappings, [
    { host_port: 5000, container_port: 5000, protocol: 'tcp' },
    { host_port: 5432, container_port: 5432, protocol: 'tcp' },
  ])
  const containers = parseDockerPsOutput('abc123def4567890|immich|ghcr.io/immich/app:latest|Up 2 hours|0.0.0.0:2283->2283/tcp')
  assert.equal(containers.length, 1)
  assert.equal(containers[0].name, 'immich')
  assert.equal(containers[0].image, 'ghcr.io/immich/app:latest')
  assert.equal(containers[0].port_mappings[0].host_port, 2283)
})

test('区分飞牛应用、Docker 容器、docker-proxy、系统服务和未知服务', () => {
  const containerId = 'a'.repeat(64)
  const raw = {
    fnos_apps: {
      moogo: { appname: 'moogo', display_name: '牛达 MooGo', version: '1.3.23', service_port: '9800' },
      editor: { appname: 'editor', display_name: '文档编辑器', version: '1.0.2', service_port: null },
    },
    proc_data: {
      '555': { cmdline: '/usr/bin/python3 /vol1/@appcenter/moogo/server.py', cgroup: '' },
      '666': { cmdline: 'node /vol3/@appcenter/editor/server.js', cgroup: '' },
      '777': { cmdline: '/usr/bin/docker-proxy -proto tcp -host-ip 0.0.0.0 -host-port 5000 -container-ip 172.17.0.2 -container-port 5000', cgroup: '' },
      '888': { cmdline: '', cgroup: `0::/system.slice/docker-${containerId}.scope` },
    },
    docker_containers: [
      { id: containerId, name: 'immich', image: 'ghcr.io/immich/app:latest', status: 'Up', port_mappings: [{ host_port: 5000, container_port: 5000, protocol: 'tcp' }] },
    ],
  }
  const byPort = classifyOwner({ port: 9800, pid: 555, process: 'python3' }, raw)
  assert.equal(byPort.type, 'fnos_app')
  assert.equal(byPort.name, '牛达 MooGo')
  const byCmdline = classifyOwner({ port: 3000, pid: 666, process: 'node' }, raw)
  assert.equal(byCmdline.type, 'fnos_app')
  assert.equal(byCmdline.name, '文档编辑器')
  const byProxy = classifyOwner({ port: 5000, pid: 777, process: 'docker-proxy' }, raw)
  assert.equal(byProxy.type, 'docker_proxy')
  assert.equal(byProxy.name, 'immich')
  const byCgroup = classifyOwner({ port: 9000, pid: 888, process: 'immich-server' }, raw)
  assert.equal(byCgroup.type, 'docker')
  assert.equal(byCgroup.name, 'immich')
  const system = classifyOwner({ port: 8080, pid: 123, process: 'nginx' }, raw)
  assert.equal(system.type, 'system')
  assert.equal(system.name, 'Web 服务（Nginx）')
  const unknown = classifyOwner({ port: 7777, pid: 999, process: 'my-service' }, raw)
  assert.equal(unknown.type, 'unknown')
  assert.equal(unknown.name, 'my-service')
  assert.equal(typeLabel('fnos_app'), '飞牛应用')
})

test('监听范围和摘要统计', () => {
  assert.equal(classifyReachability('0.0.0.0'), 'external')
  assert.equal(classifyReachability('127.0.0.1'), 'local')
  assert.equal(classifyReachability('172.17.0.2'), 'container')
  const summary = summarize([
    { owner: { type: 'fnos_app' }, web: { is_web: true }, reachability: 'external' },
    { owner: { type: 'docker_proxy' }, web: { is_web: true }, reachability: 'external' },
    { owner: { type: 'system' }, web: { is_web: false }, reachability: 'local' },
    { owner: { type: 'unknown' }, web: { is_web: false }, reachability: 'external' },
  ])
  assert.deepEqual(summary, {
    total: 4, web: 2, fnos_app: 1, docker: 1, system: 1, kernel: 0, unknown: 1,
    external: 3, local: 1, container: 0,
  })
})
