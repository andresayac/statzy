# Single sign-on with SAML 2.0

An organization signs in with its identity provider through OpenID Connect or
SAML 2.0. Choose SAML when the provider only offers it (ADFS, Shibboleth), or
when the organization's IT sets up apps with it (an enterprise app in
Microsoft Entra ID or Okta). Everything else is the same as with OpenID
Connect: the email domains that sign in with the provider, the rules that
give teams by the provider's groups, *Only single sign-on*, and
[directory sync](scim.md).

## What the provider needs

On the organization's page, **Single sign-on › Set up** with **SAML 2.0**
shows the three values the provider asks for:

| At the provider | Value |
|---|---|
| Entity ID, Identifier, Audience | `PUBLIC_URL/api/auth/sso/saml/metadata` |
| Reply URL, ACS URL, Single sign-on URL (HTTP-POST) | `PUBLIC_URL/api/auth/sso/saml/acs` |
| Metadata URL, for providers that read it | `PUBLIC_URL/api/auth/sso/saml/metadata` |

And what it sends:

- **The email**, as the NameID (format `emailAddress`) or as an attribute
  (`email`, `mail`, or the claims Microsoft and ADFS use). A NameID that is not
  an email (Entra's persistent id) is fine when the email comes as an
  attribute.
- **The groups**, in the attribute the platform's settings name (*Groups
  attribute*, `groups` unless changed), if rules give teams by group.
- **A name**, optionally: `displayName`, or the first and last name.

The answer must be signed: the response, its assertion or both. The request
the platform sends is not signed, and assertions are not encrypted: turn off
"client signature required" and "encrypt assertions" at the provider if it
has them on.

## What the platform needs

One of three:

- **The address of the provider's metadata** (recommended). It is read
  again each time the settings are saved, so a new certificate is picked up
  by saving.
- **Its metadata**, pasted.
- **By hand**: its entity id, its sign-in address (HTTP-Redirect binding) and
  its signing certificate (PEM). Paste the old and the new certificate
  together while the provider changes it.

The settings show each certificate's end date, with a warning in the last 30
days. Sign-ins fail once it has ended, until the new one is added.

The email domains it signs in must be the organization's verified domains
(see [Email domains](features.md), on the same page, above single sign-on),
as with OpenID Connect.

### Microsoft Entra ID

1. **Enterprise applications › New application › Create your own
   application**, "Integrate any other application you don't find in the
   gallery".
2. **Single sign-on › SAML**. Basic SAML Configuration: Identifier =
   the Entity ID above, Reply URL = the ACS URL above.
3. Attributes & Claims: keep the email (`user.mail`, or
   `user.userprincipalname` when it is the email). **Add a group claim** for
   the groups rules use: Entra sends their ids in
   `http://schemas.microsoft.com/ws/2008/06/identity/claims/groups`. Put that
   name in *Groups attribute*, and the group ids in the rules.
4. Copy the **App Federation Metadata Url** into the platform.
5. Assign the users or groups who may sign in (**Users and groups**).

### Okta

1. **Applications › Create App Integration › SAML 2.0**.
2. Single sign-on URL = the ACS URL; Audience URI = the Entity ID; Name ID
   format = EmailAddress; Application username = Email.
3. Group Attribute Statements: name `groups`, a filter for the groups rules
   use.
4. Copy the **Metadata URL** (Sign On tab) into the platform.

### Keycloak

1. In the realm, **Clients › Create client**, type SAML, Client ID = the
   Entity ID above.
2. Valid redirect URIs and *Assertion Consumer Service POST Binding URL* =
   the ACS URL. Name ID format `email`, *Force name ID format* on.
3. Keys: *Client signature required* off. *Sign documents* or *Sign
   assertions* on (either is enough).
4. Client scopes › the client's dedicated scope › **Add mapper › By
   configuration › Group list**: name and attribute name `groups`, *Full
   group path* off.
5. The metadata address is `https://KEYCLOAK/realms/REALM/protocol/saml/descriptor`.

### ADFS

1. **Relying Party Trusts › Add**, claims aware, import from the platform's
   metadata URL (or enter the Entity ID and the ACS URL by hand).
2. Claim issuance policy: send *E-Mail-Address* as *Name ID* (format Email)
   and *Token-Groups - Unqualified Names* as
   `http://schemas.xmlsoap.org/claims/Group`, the *Groups attribute* to put in
   the platform.
3. The metadata address is
   `https://ADFS/FederationMetadata/2007-06/FederationMetadata.xml`.

## How a sign-in works

1. The sign-in page's button (or the email, with several organizations)
   sends the browser to the provider with a request, and a cookie ties the
   sign-in to that browser for ten minutes.
2. The provider posts its answer to the ACS URL, from its own site. That post
   carries none of the browser's cookies, so the answer waits, kept for that
   sign-in, and the browser goes on to the platform at once.
3. With the cookie, the answer is checked: signed with one of the provider's
   certificates, from its entity id, for this installation (audience and
   recipient), within its time window (a minute of clock difference is
   allowed), and answering the request that browser started. An answer is
   taken once.
4. The person is found by who they are at the provider (the NameID, or their
   email when the provider sends a new NameID each time), or by their email;
   someone new gets an account only when a rule gives them a team. Their teams
   follow their groups, as with OpenID Connect.

A sign-in started at the provider (a tile in its portal) begins again from
the platform: the browser goes back to the provider with a request, and the
provider, which already knows the person, answers it at once.

## When it does not work

The sign-in page says why, and the server's log says what the provider's
answer had wrong.

| The sign-in page says | Look at |
|---|---|
| The answer could not be checked | The log: *Invalid signature* (the certificate changed: save the settings again, or paste the new one), *audience mismatch* (the Entity ID at the provider), *Unknown SAML issuer* (the provider's entity id), *No valid subject confirmation* (the ACS URL at the provider, or the server's clock). |
| The provider did not give your email | Send the email as the NameID or as an attribute. |
| No team yet | A rule for one of the person's groups, and that the provider sends the groups attribute the settings name. |
| The sign-in expired or was started in another browser | It took more than ten minutes, or the browser blocks the platform's cookies. |
