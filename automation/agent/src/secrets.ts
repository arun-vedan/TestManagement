// Secrets stay on the runner (GV-02): ${secret.loginPassword} is read from
// SRCKUBE_SECRET_LOGINPASSWORD on this machine, never sent by the server.

export function secretEnvName(name: string): string {
  return 'SRCKUBE_SECRET_' + name.toUpperCase().replace(/[.-]/g, '_');
}

export function envSecrets(env: NodeJS.ProcessEnv): (name: string) => string | undefined {
  return (name) => env[secretEnvName(name)];
}
