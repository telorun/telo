//! The DNS servers the control plane proves domains by. On Linux and macOS it reads `/etc/resolv.conf` itself; on
//! Windows, which has no such file, they are read from the registry's TCP/IP interface settings (`NameServer`,
//! else `DhcpNameServer`) through `reg query`, so nothing unsafe is called. No Node twin.

use std::net::{IpAddr, SocketAddr};

const INTERFACES: [&str; 2] = [
    r"HKLM\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces",
    r"HKLM\SYSTEM\CurrentControlSet\Services\Tcpip6\Parameters\Interfaces",
];

/// The servers of this Windows machine, in the registry's order, each once; `Err` names why none could be read.
pub fn windows() -> Result<Vec<SocketAddr>, String> {
    let mut text = String::new();
    for key in INTERFACES {
        let output = std::process::Command::new("reg")
            .args(["query", key, "/s"])
            .output()
            .map_err(|error| format!("reg query cannot be run: {error}"))?;
        // A machine without IPv6 has no Tcpip6 key.
        if output.status.success() {
            text.push_str(&String::from_utf8_lossy(&output.stdout));
        }
    }
    Ok(servers(&text))
}

/// The servers named in `reg query /s` output: each interface's `NameServer` where it sets one, else its
/// `DhcpNameServer`.
pub fn servers(text: &str) -> Vec<SocketAddr> {
    let mut found: Vec<SocketAddr> = Vec::new();
    let mut interface: (Vec<IpAddr>, Vec<IpAddr>) = (Vec::new(), Vec::new());
    let flush = |interface: &mut (Vec<IpAddr>, Vec<IpAddr>), found: &mut Vec<SocketAddr>| {
        let (set, dhcp) = std::mem::take(interface);
        let chosen = if set.is_empty() { dhcp } else { set };
        for address in chosen {
            let server = SocketAddr::new(address, 53);
            if !found.contains(&server) {
                found.push(server);
            }
        }
    };
    for line in text.lines() {
        if line.starts_with("HKEY_") {
            flush(&mut interface, &mut found);
            continue;
        }
        let mut words = line.split_whitespace();
        let (Some(name), Some("REG_SZ")) = (words.next(), words.next()) else { continue };
        let addresses = words.flat_map(|word| word.split(',')).filter_map(|word| word.trim().parse::<IpAddr>().ok());
        match name {
            "NameServer" => interface.0.extend(addresses),
            "DhcpNameServer" => interface.1.extend(addresses),
            _ => {}
        }
    }
    flush(&mut interface, &mut found);
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_set_server_comes_before_the_dhcp_one_of_its_interface() {
        let text = "\r\n\
HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters\\Interfaces\\{a}\r\n\
    EnableDHCP    REG_DWORD    0x1\r\n\
    NameServer    REG_SZ    \r\n\
    DhcpNameServer    REG_SZ    192.168.1.1 192.168.1.2\r\n\
\r\n\
HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters\\Interfaces\\{b}\r\n\
    NameServer    REG_SZ    1.1.1.1,192.168.1.1\r\n\
    DhcpNameServer    REG_SZ    10.0.0.1\r\n\
HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Services\\Tcpip6\\Parameters\\Interfaces\\{c}\r\n\
    DhcpNameServer    REG_SZ    fe80::1\r\n";
        let named: Vec<String> = servers(text).iter().map(ToString::to_string).collect();
        assert_eq!(named, ["192.168.1.1:53", "192.168.1.2:53", "1.1.1.1:53", "[fe80::1]:53"]);
    }
}
