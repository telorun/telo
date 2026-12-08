{{/* The relay's port: the Service's port and the agent's numbered targetPort. */}}
{{- define "telo-agent.relayPort" -}}8443{{- end -}}

{{- define "telo-agent.readinessPort" -}}8090{{- end -}}

{{/* The labels without `app.kubernetes.io/name`, for an object that names itself: a repeated key is refused by Flux's post-render parse. */}}
{{- define "telo-agent.releaseLabels" -}}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "telo-agent.labels" -}}
app.kubernetes.io/name: telo-agent
{{ include "telo-agent.releaseLabels" . }}
{{- end -}}

{{- define "telo-agent.selector" -}}
app.kubernetes.io/name: telo-agent
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{/* The image as the chart wants it: by digest when one is given, else by tag. */}}
{{- define "telo-agent.chartImage" -}}
{{- if .Values.image.digest -}}
{{ .Values.image.repository }}@{{ .Values.image.digest }}
{{- else -}}
{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}
{{- end -}}
{{- end -}}

{{/* The image and release the Deployment is given. A values-only upgrade never downgrades: when the live
     Deployment's `deploy.telo.run/release` is newer than the chart's appVersion (the agent updated itself),
     the live image and release are kept. */}}
{{- define "telo-agent.pin" -}}
{{- $image := include "telo-agent.chartImage" . -}}
{{- $release := .Chart.AppVersion -}}
{{- $live := lookup "apps/v1" "Deployment" .Release.Namespace .Release.Name -}}
{{- if $live -}}
{{- $annotations := dig "spec" "template" "metadata" "annotations" dict $live -}}
{{- $liveRelease := get $annotations "deploy.telo.run/release" -}}
{{- $liveImage := get $annotations "deploy.telo.run/image" -}}
{{- if and $liveRelease $liveImage -}}
{{- if eq ((semver $liveRelease).Compare (semver $release)) 1 -}}
{{- $image = $liveImage -}}
{{- $release = $liveRelease -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- dict "image" $image "release" $release | toJson -}}
{{- end -}}

{{- define "telo-agent.enrollmentSecret" -}}
{{- with .Values.enrollment.existingSecret -}}{{ tpl . $ }}{{- else -}}{{ printf "%s-enrollment" .Release.Name }}{{- end -}}
{{- end -}}

{{- define "telo-agent.enrollmentKey" -}}
{{- if .Values.enrollment.existingSecret -}}{{ .Values.enrollment.existingSecretKey }}{{- else -}}token{{- end -}}
{{- end -}}

{{/* The release namespace's Secrets the agent reads by name, as a JSON list. */}}
{{- define "telo-agent.readSecrets" -}}
{{- $names := list (include "telo-agent.enrollmentSecret" .) -}}
{{- range .Values.image.pullSecrets }}{{ $names = append $names . }}{{ end -}}
{{- range .Values.runtimeImage.pullSecrets }}{{ $names = append $names . }}{{ end -}}
{{- if .Values.routing.ingressTlsSecret }}{{ $names = append $names .Values.routing.ingressTlsSecret }}{{ end -}}
{{- $names | uniq | toJson -}}
{{- end -}}

{{/* A value as JSON, whole numbers as integers: Helm reads every number as a float, which prints 4.29e+09. */}}
{{- define "telo-agent.json" -}}
{{- if kindIs "map" . -}}
{{- $parts := list -}}
{{- range $key, $value := . -}}
{{- $parts = append $parts (printf "%s:%s" ($key | toJson) (include "telo-agent.json" $value)) -}}
{{- end -}}
{{- printf "{%s}" (join "," $parts) -}}
{{- else if kindIs "slice" . -}}
{{- $parts := list -}}
{{- range $value := . -}}
{{- $parts = append $parts (include "telo-agent.json" $value) -}}
{{- end -}}
{{- printf "[%s]" (join "," $parts) -}}
{{- else if kindIs "float64" . -}}
{{- printf "%d" (int64 .) -}}
{{- else -}}
{{- toJson . -}}
{{- end -}}
{{- end -}}

{{/* The entries of a map that are set. */}}
{{- define "telo-agent.compact" -}}
{{- $out := dict -}}
{{- range $key, $value := . -}}
{{- if not (empty $value) }}{{ $_ := set $out $key $value }}{{ end -}}
{{- end -}}
{{- toJson $out -}}
{{- end -}}

{{/* The agent's config.yaml (JSON is YAML): the `kubernetes` member, `update`, `limits`, `sessions` and
     `controlPlane`. */}}
{{- define "telo-agent.config" -}}
{{- $v := .Values -}}
{{- $kubernetes := dict "namespacePrefix" $v.namespacePrefix "install" .Release.Name "relayService" (printf "%s-relay" .Release.Name) "namespaceRole" (printf "%s-namespace" .Release.Name) "confinementPolicy" (printf "%s-confinement" .Release.Name) -}}
{{- $sections := dict
  "image" (dict "pullSecrets" $v.image.pullSecrets)
  "instances" (dict "architecture" $v.instances.architecture "nodeSelector" $v.instances.nodeSelector "tolerations" $v.instances.tolerations "runtimeClassName" $v.instances.runtimeClassName)
  "runtimeImage" (dict "repository" $v.runtimeImage.repository "pullSecrets" $v.runtimeImage.pullSecrets)
  "routing" (dict "mode" $v.routing.mode "ingressClassName" $v.routing.ingressClassName "ingressTlsSecret" $v.routing.ingressTlsSecret)
  "gateway" (dict "name" $v.gateway.name "namespace" $v.gateway.namespace "dataPlaneNamespaces" $v.gateway.dataPlaneNamespaces)
  "certificates" (dict "http01Issuer" $v.certificates.http01Issuer "dns01Issuer" $v.certificates.dns01Issuer "internalIssuer" $v.certificates.internalIssuer "external" $v.certificates.external)
  "storage" (dict "storageClass" $v.storage.storageClass)
  "closures" (dict "storageClass" $v.closures.storageClass "size" $v.closures.size "accessMode" $v.closures.accessMode)
  "network" (dict "egressExcept" $v.network.egressExcept) -}}
{{- range $name, $raw := $sections -}}
{{- $set := include "telo-agent.compact" $raw | fromJson -}}
{{- if $set }}{{ $_ := set $kubernetes $name $set }}{{ end -}}
{{- end -}}
{{- $config := dict "kubernetes" $kubernetes "update" $v.update -}}
{{- with $v.controlPlane.upstream }}{{ $_ := set $config "controlPlane" (dict "upstream" (tpl . $)) }}{{ end -}}
{{- if $v.limits }}{{ $_ := set $config "limits" $v.limits }}{{ end -}}
{{- if $v.sessions }}{{ $_ := set $config "sessions" $v.sessions }}{{ end -}}
{{- include "telo-agent.json" $config -}}
{{- end -}}

{{/* A CEL test that the string expression `var` is a namespace of the agent's grammar. */}}
{{- define "telo-agent.allowedNamespace" -}}
{{- $prefix := .root.Values.namespacePrefix -}}
({{ .var }} in [{{ range $index, $suffix := list "state" "closures" "edge" "check-a" "check-b" "check-c" }}{{ if $index }}, {{ end }}'{{ $prefix }}-{{ $suffix }}'{{ end }}] || {{ .var }}.startsWith('{{ $prefix }}-app-') || {{ .var }}.startsWith('{{ $prefix }}-session-'))
{{- end -}}

{{/* A CEL test that the namespace object `var` carries this install's label: the Helm release name. */}}
{{- define "telo-agent.installed" -}}
(has({{ .var }}.metadata.labels) && 'deploy.telo.run/install' in {{ .var }}.metadata.labels && {{ .var }}.metadata.labels['deploy.telo.run/install'] == '{{ .root.Release.Name }}')
{{- end -}}

{{/* A CEL test that field `field` of `new` and `old` is the same, absent in both or equal. */}}
{{- define "telo-agent.same" -}}
(has({{ .new }}.{{ .field }}) ? (has({{ .old }}.{{ .field }}) && {{ .new }}.{{ .field }} == {{ .old }}.{{ .field }}) : !has({{ .old }}.{{ .field }}))
{{- end -}}

{{/* Those tests for every field of a list, joined by `&&`. */}}
{{- define "telo-agent.sameAll" -}}
{{- $parts := list -}}
{{- range $field := .fields -}}
{{- $parts = append $parts (include "telo-agent.same" (dict "new" $.new "old" $.old "field" $field)) -}}
{{- end -}}
{{- join " && " $parts -}}
{{- end -}}
