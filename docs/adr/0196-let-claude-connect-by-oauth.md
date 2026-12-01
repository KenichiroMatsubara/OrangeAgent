# Let Claude connect by OAuth, granting an Operator Token



Clients register by Dynamic Client Registration (RFC 7591). A registration is sealed into the client_id itself with the deployment's credential key instead of being stored, because Claude registers a new client on every fresh connection and a stored table would only grow. Removing the key, or changing the client_id format, would make every connected app register again.

## Considered Options

- **Client ID Metadata Documents instead of registration.** Claude recommends it and it stores nothing either, but it makes the Worker fetch a URL a client names. Registration was chosen; a client_id that is a URL can be accepted beside it later.
- **A sliding grant renewed by every refresh.** Rejected for the same reason ADR 0193 rejected one for the CLI.
- **A table of registered clients.** It allows revoking a client, but approvals are revoked per grant on 接続, and the table would grow with every connection.
