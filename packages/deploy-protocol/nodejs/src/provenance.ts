/**
 * A repository's URL without its credentials: the user information of an `http` or `https` URL, the
 * password of any other. Text that is no such URL (`git@host:path`, a local path) holds none.
 */
export function withoutCredentials(repository: string): string {
  const match = /^([A-Za-z][A-Za-z0-9+.-]*:\/\/)([^/?#]*)@([\s\S]*)$/.exec(repository);
  if (!match) return repository;
  const [, scheme, user, rest] = match as unknown as [string, string, string, string];
  const name = user.split(":")[0]!;
  return /^https?:/i.test(scheme) || name === "" ? scheme + rest : `${scheme}${name}@${rest}`;
}
