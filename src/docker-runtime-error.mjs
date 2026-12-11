// Recognize Docker's profile setup denial, not ordinary app permission errors.
export function dockerRuntimeError(message) {
  const detail = String(message);
  if (/docker-default|apparmor_parser/i.test(detail) &&
      /access denied|policy admin|permission denied|operation not permitted/i.test(detail)) {
    return Object.assign(new Error('Docker could not load its required AppArmor profile. LightNAS stopped without disabling AppArmor. If this is a Proxmox LXC guest, ask the host administrator to verify supported nested Docker settings before retrying.'), {
      code: 'DOCKER_APPARMOR_DENIED', status: 409
    });
  }
  return Object.assign(new Error(`Docker: ${detail}`), { status: 409 });
}
