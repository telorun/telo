#!/bin/sh
# Ends one program's whole process tree when its owner says so or is gone.
#
#   posix.sh <marker> [late]
#
# The owner holds standard input open for as long as the program may run, so it ends with the
# owner however the owner ends, a SIGKILL included. Lines read before that:
#   adopt <pid>   the program's process, the leader of a session of its own
#   exited        that process has ended, so its number may name another one by now
# The tree is every process whose environment holds <marker>, every one of the program's group
# or session, and every descendant of those. `late` says the program was started before this
# script. Exit status 0: none of the tree is left.

# Only the end of standard input ends this script: whoever stops the owner may signal it too.
trap '' HUP INT QUIT TERM

marker=$1
late=$2
root=
exited=

if [ -r /proc/self/stat ]; then
  # Reads a stat file into $stat; past its last `) ` come the state, the parent, the group, the
  # session and, 20th, the start time. The name before it may hold anything, a newline included.
  read_stat() {
    stat=
    while IFS= read -r line; do stat="$stat$line "; done
  }
  read_stat <"/proc/$$/stat"
  set -- ${stat##*") "}
  born=${20}
  [ -z "$late" ] || born=0

  # `<pid> <parent> <group> <session>` of each process that is not older than the program.
  processes() {
    for directory in /proc/[0-9]*; do
      stat=
      { read_stat <"$directory/stat"; } 2>/dev/null
      set -- ${stat##*") "}
      [ $# -ge 20 ] && [ "${20}" -ge "$born" ] || continue
      case $1 in Z | X) ;; *) echo "${directory#/proc/} $2 $3 $4" ;; esac
    done
  }
  # The processes to ask are read at once, from every environment that holds the marker anywhere
  # (xargs keeps the argument list within its limit; /proc/self/environ keeps it from being
  # empty); each is then asked by itself, since the marker may be only part of another name or a
  # value.
  suspects() {
    printf '%s\n' /proc/self/environ /proc/[0-9]*/environ | xargs grep -l "$marker=" 2>/dev/null |
      while read -r path; do
        path=${path#/proc/}
        echo " ${path%/environ} "
      done
  }
  is_marked() {
    case $suspected in *" $1 "*) { tr '\0' '\n' <"/proc/$1/environ"; } 2>/dev/null | grep -q "^$marker=" ;; *) false ;; esac
  }
else
  processes() {
    ps -axo pid=,ppid=,pgid=,stat= | while read -r pid parent group state; do
      case $state in Z*) ;; *) echo "$pid $parent $group $group" ;; esac
    done
  }
  # The processes to ask are read at once; each is then asked by itself, since what another
  # holds in its environment could pass for a line naming it.
  suspects() {
    ps -axEww -o pid=,command= | grep " $marker=" | while read -r pid rest; do echo " $pid "; done
  }
  is_marked() {
    case $suspected in *" $1 "*) ps -p "$1" -Eww -o command= 2>/dev/null | grep -q " $marker=" ;; *) false ;; esac
  }
fi

# Sets $found to the members of the tree that are not in $stopped.
find_members() {
  table=$(processes)
  suspected=$(suspects)
  found=
  while read -r pid parent group session; do
    [ -n "$pid" ] && [ "$pid" != $$ ] || continue
    case "$stopped" in *" $pid "*) continue ;; esac
    if [ -n "$root" ] && [ "$pid" = "$root" ]; then
      [ -z "$exited" ] || continue
    elif [ -n "$root" ] && { [ "$group" = "$root" ] || [ "$session" = "$root" ]; }; then
      :
    else
      is_marked "$pid" || continue
    fi
    found="$found $pid"
  done <<END
$table
END
  while :; do
    before=$found
    while read -r pid parent group session; do
      case "$stopped$found " in *" $pid "*) continue ;; esac
      case "$stopped$found " in *" $parent "*) found="$found $pid" ;; esac
    done <<END
$table
END
    [ "$found" != "$before" ] || break
  done
}

# Whether any of $stopped is still there, neither gone nor a zombie.
any_left() {
  table=$(processes)
  while read -r pid parent group session; do
    case "$stopped" in *" $pid "*) return 0 ;; esac
  done <<END
$table
END
  return 1
}

while read -r command argument; do
  case $command in
    adopt) root=$argument ;;
    exited) exited=1 ;;
  esac
done

# A stopped process starts no other one, so once a look finds nothing new the tree is complete.
stopped=' '
find_members
while [ -n "$found" ]; do
  kill -STOP $found 2>/dev/null
  stopped="$stopped${found# } "
  find_members
done
[ "$stopped" != ' ' ] || exit 0

kill -KILL $stopped 2>/dev/null
tries=0
while any_left; do
  tries=$((tries + 1))
  if [ $tries -gt 100 ]; then
    echo "these processes could not be ended:$stopped" >&2
    exit 1
  fi
  sleep 0.1
done
exit 0
