{{- define "telo-control-plane.name" -}}{{ .Release.Name }}-control-plane{{- end -}}

{{- define "telo-control-plane.labels" -}}
app.kubernetes.io/name: telo-control-plane
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "telo-control-plane.selector" -}}
app.kubernetes.io/name: telo-control-plane
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{/* The host the control plane answers at: controlPlane.host, else telo.<baseDomain>. */}}
{{- define "telo-control-plane.host" -}}
{{- .Values.controlPlane.host | default (and .Values.baseDomain (printf "telo.%s" .Values.baseDomain)) -}}
{{- end -}}

{{- define "telo-control-plane.address" -}}https://{{ include "telo-control-plane.host" . }}{{- end -}}

{{/* Studio's own address where it is served at another host; empty otherwise. */}}
{{- define "telo-control-plane.studioUrl" -}}
{{- with .Values.studio.host }}https://{{ . }}{{ end -}}
{{- end -}}

{{/* "true" while anything is kept in files of the state directory: the store, blobs or backups. */}}
{{- define "telo-control-plane.fileBacked" -}}
{{- $s3 := and (hasPrefix "s3://" .Values.blobs.url) (hasPrefix "s3://" .Values.backups.url) -}}
{{- if or (not .Values.database.existingSecret) (not $s3) }}true{{ end -}}
{{- end -}}

{{- define "telo-control-plane.image" -}}
{{- if .Values.image.digest -}}
{{ .Values.image.repository }}@{{ .Values.image.digest }}
{{- else -}}
{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}
{{- end -}}
{{- end -}}

{{/* The agent's image, which the container `enrollment` runs: the agent of this release. */}}
{{- define "telo-control-plane.agentImage" -}}
{{- $image := .Values.agent.image | default dict -}}
{{- $repository := $image.repository | default "docker.io/telorun/telo-agent" -}}
{{- if $image.digest -}}
{{ $repository }}@{{ $image.digest }}
{{- else -}}
{{ $repository }}:{{ $image.tag | default .Chart.AppVersion }}
{{- end -}}
{{- end -}}

{{- define "telo-control-plane.enrollmentSecret" -}}{{ .Release.Name }}-enrollment{{- end -}}

{{- define "telo-control-plane.stateDir" -}}/var/lib/telo-control-plane{{- end -}}

{{/* The settings `serve` and `relay` share, as env entries; `.root` is the chart's context. The relay opens the store
     and its backups, never the blobs, so it is given no blob location. */}}
{{- define "telo-control-plane.settings" -}}
{{- $values := .root.Values -}}
{{- with $values.database.existingSecret }}
- name: TELO_CONTROL_PLANE_DATABASE_URL
  valueFrom:
    secretKeyRef: { name: {{ . }}, key: {{ $values.database.existingSecretKey }} }
{{- end }}
{{- with $values.encryptionKey.existingSecret }}
- name: TELO_CONTROL_PLANE_ENCRYPTION_KEY
  valueFrom:
    secretKeyRef: { name: {{ . }}, key: {{ $values.encryptionKey.existingSecretKey }} }
{{- end }}
{{- if not .relay }}
{{- with $values.name }}
- { name: TELO_CONTROL_PLANE_NAME, value: {{ . | quote }} }
{{- end }}
{{- with $values.blobs.url }}
- { name: TELO_CONTROL_PLANE_BLOB_URL, value: {{ . | quote }} }
{{- end }}
{{- end }}
{{- with $values.backups.url }}
- { name: TELO_CONTROL_PLANE_BACKUP_URL, value: {{ . | quote }} }
{{- end }}
{{- with $values.trustedProxies }}
- { name: TELO_CONTROL_PLANE_TRUSTED_PROXIES, value: {{ join "," . | quote }} }
{{- end }}
{{- with $values.sessions.maxPerOwner }}
- { name: TELO_CONTROL_PLANE_MAX_SESSIONS_PER_OWNER, value: {{ . | int64 | quote }} }
{{- end }}
{{- with $values.shares.maxConnectedPerOwner }}
- { name: TELO_CONTROL_PLANE_MAX_CONNECTED_SHARES_PER_OWNER, value: {{ . | int64 | quote }} }
{{- end }}
{{- with $values.shares.maxBytesPerSecond }}
- { name: TELO_CONTROL_PLANE_MAX_SHARE_BYTES_PER_SECOND, value: {{ . | int64 | quote }} }
{{- end }}
{{- with $values.packageUpstream }}
- { name: TELO_CONTROL_PLANE_PACKAGE_UPSTREAM, value: {{ . | quote }} }
{{- end }}
{{- end -}}

{{/* What `serve` and `relay` take whole from Secrets. The relay needs the blob store's credentials only for the
     S3 backups it opens, and none of the session agent's secrets. */}}
{{- define "telo-control-plane.envFrom" -}}
{{- $values := .root.Values -}}
{{- $blobs := $values.blobs.existingSecret -}}
{{- if .relay }}{{ $blobs = and (hasPrefix "s3://" $values.backups.url) $values.blobs.existingSecret }}{{ end -}}
{{- $agent := and (not .relay) $values.sessionAgent.existingSecret -}}
{{- if or $blobs $agent }}
envFrom:
  {{- with $blobs }}
  - secretRef: { name: {{ . }} }
  {{- end }}
  {{- with $agent }}
  - prefix: TELO_CONTROL_PLANE_SESSION_AGENT_SECRET_
    secretRef: { name: {{ . }} }
  {{- end }}
{{- end }}
{{- end -}}
