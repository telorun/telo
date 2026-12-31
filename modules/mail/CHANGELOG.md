# Changelog

## 0.5.2 - 2026-12-31
### Fixed
* Field descriptions holding a comma are no longer cut off at it, so editor hover and completion show the whole sentence.

## 0.5.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.0 - 2026-12-26
### Added
* Breaking: a mail send under a redelivery or durable re-run is refused unless in `Idempotency.Once`; a plain `retry:` on it repeats only `ERR_MAIL_NOT_SENT`, the new code for a send that sent nothing.

  - `ERR_MAIL_UNAVAILABLE` now means the outcome is unknown, so a `catches:` handling an unavailable service also names `ERR_MAIL_NOT_SENT`

  - `Mail.Smtp` throws `ERR_MAIL_NOT_SENT` for a refused connection, a temporary refusal or a failure before the whole message was handed over

## 0.4.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.3.0 - 2026-12-13
### Added
* Export the contract's shapes: Message, Address, Recipients, Attachment and SendResult, which Transport now takes as its input and output, so a library or application types a message without restating it. Validation is unchanged.

## 0.2.2 - 2026-11-22
### Security
* Refreshed locked dependency versions within their declared ranges, as part of a workspace-wide refresh that clears known security advisories.

## 0.2.1 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.2.0 - 2026-11-04
### Added
* New module. Mail sends transactional email through one contract, the abstract Mail.Transport: inputs from, to, cc, bcc (each to/cc/bcc one address or a list, an address being a string or { name, address }), replyTo, subject, text and/or html (at least one required, refused by the contract otherwise), headers and attachments ({ filename, content as bytes, contentType }); output { messageId, accepted, rejected }, where some recipients being rejected is a result, not an error; its throws ceiling is ERR_MAIL_REJECTED (message, sender, credentials or every recipient refused) and ERR_MAIL_UNAVAILABLE (unreachable, timed out, failed on its side, or a temporary refusal). Mail.Smtp delivers over SMTP through a nodemailer connection pool opened when the resource starts and closed when it stops, configured with host, port, secure, starttls (require, opportunistic or never), auth { user, pass }, a required default from, pool { maxConnections, maxMessages } and timeout (30s when omitted); a 4xx or 503 reply is ERR_MAIL_UNAVAILABLE, any other 5xx and a refused envelope or sign-in ERR_MAIL_REJECTED, and a message never makes it read a file or fetch a URL. Mail.Capture records every message in memory and answers a fresh message id with every recipient accepted; Mail.CaptureRead (capture: a reference to a Mail.Capture, input { to? }) returns { messages }, oldest first, each as it was sent plus its messageId, optionally only those with an address among their to recipients, compared case-insensitively. Requires telo 0.108.0 or newer.
