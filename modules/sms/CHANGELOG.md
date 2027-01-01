# Changelog

## 0.5.2 - 2026-12-31
### Fixed
* Field descriptions holding a comma are no longer cut off at it, so editor hover and completion show the whole sentence.

## 0.5.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.0 - 2026-12-26
### Added
* Breaking: an SMS send under a redelivery or durable re-run is refused unless in `Idempotency.Once`; a plain `retry:` on it repeats only `ERR_SMS_NOT_SENT`, the new code for a send that sent nothing.

  - `ERR_SMS_UNAVAILABLE` now means the outcome is unknown, so a `catches:` handling an unavailable service also names `ERR_SMS_NOT_SENT`

## 0.4.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.3.0 - 2026-12-13
### Added
* Export the contract's shapes: Message, PhoneNumber and SendResult, which Transport now takes as its input and output, so a library or application types a message without restating it. Validation is unchanged.

## 0.2.1 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.2.0 - 2026-11-04
### Added
* New module. Sms sends text messages through one contract, the abstract Sms.Transport: inputs to (an E.164 number such as +15551234567), from (an E.164 number, the transport's default when omitted) and text; output { messageId, status }, status being sent or queued; its throws ceiling is ERR_SMS_REJECTED (the message, sender, recipient or credentials refused) and ERR_SMS_UNAVAILABLE (unreachable, timed out, failed on its side, or a temporary refusal such as a rate limit). A number that is not E.164 is refused by the contract. Sms.Capture records every message in memory and answers a fresh message id with status sent; Sms.CaptureRead (capture: a reference to an Sms.Capture, input { to? }) returns { messages }, oldest first, each as it was sent plus its messageId, optionally only those sent to one number. Requires telo 0.100.0 or newer.
