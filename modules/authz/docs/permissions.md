# Authz.Permissions

The closed vocabulary of permissions an application checks, written once in the manifest: `permissions: { <name>: { description? } }`. A name is printable ASCII without spaces, 1 to 128 characters. A `description` is a translatable text a role editor can show.

```yaml
kind: Authz.Permissions
metadata: { name: permissions }
permissions:
  notes.read: { description: Read every note }
  notes.write: { description: Create notes }
  notes.admin: { description: Edit and delete anyone's notes }
```

An [`Authz.RbacPolicy`](./rbac-policy.md) references it through `permissions`, inline or by `!ref`. Name it when something else reads it: a document that lists what a role editor may offer reads the reading `resources.permissions.permissions`, a map of every declared name and its description.

The policy intersects every caller's permissions with this vocabulary: a permission a role names after it left the catalog grants nothing.
