// ${secret.loginPassword} is read from SRCKUBE_SECRET_LOGINPASSWORD on this
// machine. Since AM-16 a job run against an environment may also bring the
// environment's stored secrets, fetched for that job alone; those win.

export function secretEnvName(name: string): string {
  return 'SRCKUBE_SECRET_' + name.toUpperCase().replace(/[.-]/g, '_');
}

export function envSecrets(env: NodeJS.ProcessEnv): (name: string) => string | undefined {
  return (name) => env[secretEnvName(name)];
}

/** AM-16: the job's environment values first, then this machine's. */
export function layeredSecrets(fetched: Record<string, string>, local: (name: string) => string | undefined): (name: string) => string | undefined {
  return (name) => (Object.prototype.hasOwnProperty.call(fetched, name) ? fetched[name] : local(name));
}
